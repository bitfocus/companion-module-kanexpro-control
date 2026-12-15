// The TCP link to one box: one command on the wire at a time, its reply read until the line goes quiet.
// the Home Assistant integration's link.py (Conn + Link), in node (no Companion import, so a test runs it
// headless): the reply window (timeout for the first byte, then quiet; up to SLOW_LINE more per line while a read's
// lines are still coming, SLOW_CAP in all; an echoing console ends at its prompt), a set's own reply read in at once,
// the 0.5 s settle and read-back, E00 (busy) retries, a silent route set sent once more.
import net from "node:net";
import { PROMPT_RE, untelnet } from "./core.js";

export const SLOW_LINE = 1.0, SLOW_CAP = 12.0;
export const SETTLE = 0.5, BUSY_RETRY = 0.5, BUSY_TRIES = 4;
const BUSY_RE = /^\s*E00\s*$/;
const SELF_INDEXED = ["inout", "iv"];
const sleep = (s) => new Promise((r) => setTimeout(r, s * 1000));

export class LinkError extends Error {}

// a mutex: one command on the wire at a time
class Lock {
  constructor() { this.p = Promise.resolve(); }
  async run(fn) {
    const prev = this.p;
    let done;
    this.p = new Promise((r) => (done = r));
    await prev;
    try { return await fn(); } finally { done(); }
  }
}

// one TCP connection to host:port, shared by every link to it (a controller and the boxes set up through it are one
// client to the controller, link.py Conn): what comes back while a command is out is that command's reply; what comes
// while nothing is out is the unit's own word, heard by every link on it
class Conn {
  constructor(host, port, key) {
    Object.assign(this, { host, port, key });
    this.lock = new Lock();
    this.links = [];
    this.sock = null;
    this.buf = "";
    this.asker = null;
    this.waiter = null;
  }
  get connected() { return !!this.sock && !this.sock.destroyed && this.sock.writable; }
  get telnet() { return this.links.some((lk) => lk.wire.telnet); }
  // an event flag, as link.py's asyncio.Event: set by data / close, cleared by wait() when it takes it
  wake() { this.flag = true; const w = this.waiter; this.waiter = null; if (w) w(); }
  // resolves true when data came (or the link closed), false after s seconds
  wait(s) {
    if (this.flag) { this.flag = false; return Promise.resolve(true); }
    return new Promise((res) => {
      const t = setTimeout(() => { this.waiter = null; res(false); }, s * 1000);
      this.waiter = () => { clearTimeout(t); this.flag = false; res(true); };
    });
  }
  async connect(quiet) {
    if (this.connected) return;
    const sock = await new Promise((res, rej) => {
      const s = net.createConnection({ host: this.host, port: this.port });
      const t = setTimeout(() => { s.destroy(); rej(new LinkError(`cannot reach ${this.host}:${this.port} (timed out)`)); }, 5000);
      s.once("connect", () => { clearTimeout(t); res(s); });
      s.once("error", (e) => { clearTimeout(t); rej(new LinkError(`cannot reach ${this.host}:${this.port} (${e.message})`)); });
    });
    sock.setNoDelay(true);
    this.sock = sock;
    sock.on("data", (data) => {
      if (this.telnet) data = untelnet(data);
      const chunk = data.toString("utf8");
      const asker = this.asker;
      for (const lk of asker ? [asker] : [...this.links]) {
        for (const ev of lk.box.eventData(chunk)) if (lk.onEvent) lk.onEvent(ev);
      }
      if (asker) { this.buf += chunk; this.wake(); }
    });
    const gone = () => { if (this.sock === sock) this.sock = null; this.wake(); };
    sock.on("error", gone);
    sock.on("close", gone);
    for (const lk of this.links) lk.status(true);
    // a console's banner and first prompt are not a reply to anything
    await sleep(quiet);
    this.buf = "";
  }
  drop() {
    if (this.sock) { this.sock.destroy(); this.sock = null; }
  }
  write(s) {
    return new Promise((res, rej) => this.sock.write(Buffer.from(s, "utf8"), (e) => (e ? rej(new LinkError(e.message)) : res())));
  }
}

const CONNS = new Map();
function connFor(link) {
  const key = `${link.host}:${link.port}`;
  let c = CONNS.get(key);
  if (!c) { c = new Conn(link.host, link.port, key); CONNS.set(key, c); }
  if (!c.links.includes(link)) c.links.push(link);
  return c;
}

export class Link {
  // onEvent(ev): the unit's own word (a touch); onStatus(ok, why): the link's state for the connection's status
  constructor(box, host, port, { onEvent = null, onStatus = null } = {}) {
    this.box = box;
    this.host = typeof host === "string" ? host.trim() : host;
    this.port = parseInt(port, 10);
    this.onEvent = onEvent;
    this.onStatus = onStatus;
    this.wire = box.wire;
    this.conn = null;
    // a box the package never asks anything (a keypad, events only) is judged by its connection
    this.listens = !box.asks().length;
    this.log = [];   // [{sent, got}] the last commands, for a test and the debug log
  }
  status(ok, why = "") { if (this.onStatus) this.onStatus(ok, why); }
  // a closed link stays closed: a read already under way stops at its next command instead of opening the box again
  c() { if (this.closed) throw new LinkError("the link was closed"); if (!this.conn) this.conn = connFor(this); return this.conn; }
  get connected() { return !!this.conn && this.conn.connected; }

  async connect() {
    const c = this.c();
    if (c.connected) return;
    await c.connect(this.wire.quiet ?? 0.25);
  }

  close() {
    this.closed = true;
    const c = this.conn; this.conn = null;
    if (!c) return;
    c.links = c.links.filter((x) => x !== this);
    if (!c.links.length) { c.drop(); if (CONNS.get(c.key) === c) CONNS.delete(c.key); }
  }

  promptAfterEcho(cmd) {
    if (!(this.wire.echo && this.wire.prompts)) return false;
    const clean = this.c().buf.replace(/\r/g, "");
    const i = clean.toLowerCase().indexOf(cmd.toLowerCase());
    if (i < 0) return false;
    return new RegExp("\\n\\s*" + PROMPT_RE.source.replace(/^\^/, "") + "\\s*$").test(clean.slice(i + cmd.length));
  }

  // send one command (the line ending is added), return what came back for it; first: how long to wait for the reply
  // to start, when longer than the box's own timeout
  send(cmd, ask = null, first = null) { return this.c().lock.run(() => this.sendHeld(cmd, ask, first)); }

  async sendHeld(cmd, ask = null, first = null) {
    let raw;
    try { raw = await this.sendRaw(cmd, ask, first); } catch (e) { this.status(false, e.message); throw e; }
    this.log.push({ sent: cmd + this.wire.end, got: raw });
    if (this.log.length > 50) this.log.shift();
    if (raw.trim()) this.status(true);
    return raw;
  }

  async sendRaw(cmd, ask, first) {
    await this.connect();
    const c = this.c();
    c.buf = ""; c.asker = this; c.flag = false;
    const t0 = Date.now();
    try {
      await c.write(cmd + this.wire.end);
      let wait = Math.max(this.wire.timeout ?? 1.5, first || 0);
      for (;;) {
        const got = await c.wait(wait);
        if (!got) break;
        if (!c.connected) break;
        if (this.promptAfterEcho(cmd)) break;
        const quiet = this.wire.quiet ?? 0.25;
        const slow = ask !== null && SLOW_LINE > quiet && (Date.now() - t0) / 1000 < SLOW_CAP && !this.box.complete(ask, c.buf);
        wait = slow ? SLOW_LINE : quiet;
      }
    } catch (e) {
      c.drop();
      throw e instanceof LinkError ? e : new LinkError(e.message);
    } finally {
      c.asker = null;
    }
    const buf = c.buf; c.buf = "";
    if (!c.connected && !buf) { c.drop(); throw new LinkError("the box closed the link"); }
    return buf;
  }

  asksFor(keys) { return this.box.asks().filter((a) => keys === null || keys.some((k) => a.keys.includes(k))); }

  // ask every read (or only those that report one of keys) and keep the readings; a box with nothing to read is kept
  // connected instead, so its events arrive and its link says whether it is there
  async poll(keys = null) {
    if (this.listens) {
      await this.c().lock.run(() => this.connect().catch((e) => { this.status(false, e.message); throw e; }));
      return;
    }
    const asks = this.asksFor(keys);
    let silent = 0;
    for (const ask of asks) {
      const raw = await this.send(ask.cmd, ask);
      if (!raw.trim()) { silent++; continue; }   // no answer is not an answer: the last readings stay
      this.box.read(ask, raw);
    }
    if (asks.length && silent === asks.length) {
      this.status(false, "no answer to " + asks.map((a) => a.cmd).join(", "));
      throw new LinkError("no answer to " + asks.map((a) => a.cmd).join(", "));
    }
  }

  busy(raw, cmd) {
    const lines = this.box.cleanReply(raw, cmd);
    return lines.length === 1 && BUSY_RE.test(lines[0]);
  }

  echoes(key) {
    if (!key) return false;
    return this.asksFor([key]).some((ask) => ask.qs.some((qn) => {
      const q = this.box.qs[qn.q - 1];
      return SELF_INDEXED.includes(q.kind) && q.key === key;
    }));
  }

  takeReply(key, lines) {
    for (const ask of this.asksFor([key])) for (const qn of ask.qs) {
      const q = this.box.qs[qn.q - 1];
      if (SELF_INDEXED.includes(q.kind) && q.key === key) this.box.parse(q, qn.n, lines);
    }
  }

  // send a control's command, take its own reply into the readings, then (after the box's busy window) read back
  async set(ctl, value = null) {
    const cmd = this.box.command(ctl, value);
    return this.c().lock.run(async () => {
      const lines = await this.sendLines(this.box, cmd, this.echoes(ctl.key));
      const key = ctl.key;
      if (!key) return;
      if (lines.length) this.takeReply(key, lines);
      await sleep(SETTLE);
      for (const ask of this.asksFor([key])) {
        let raw = await this.sendHeld(ask.cmd, ask);
        if (this.busy(raw, ask.cmd)) { await sleep(BUSY_RETRY); raw = await this.sendHeld(ask.cmd, ask); }
        if (raw.trim()) this.box.read(ask, raw);
      }
    });
  }

  // a set's command with the link held, one line in flight; E00 sent again (BUSY_TRIES); with echo, a line with no
  // answer at all is sent once more; LinkError on the first line the box refuses or is still busy for
  async sendLines(box, cmd, echo = false) {
    const out = [];
    for (const line of cmd.split(/\r?\n/).filter((x) => x.trim())) {
      let silentAgain = echo, got = [], raw = "";
      for (let k = 1; k <= BUSY_TRIES; k++) {
        raw = await this.sendHeld(line);
        got = box.cleanReply(raw, line);
        const busy = got.length === 1 && BUSY_RE.test(got[0]);
        if (!busy && !(silentAgain && !got.length)) break;
        if (!busy) silentAgain = false;
        else if (k === BUSY_TRIES) throw new LinkError(`busy: the box did not take ${line}`);
        await sleep(BUSY_RETRY * k);
      }
      if (got.length && box.refuse.first(got) !== null) throw new LinkError(`refused: ${line}`);
      out.push(...got);
    }
    return out;
  }
}
