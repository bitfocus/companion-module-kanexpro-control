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

// a box whose profile names its fast readings (p.fast: the HDMI matrices that refuse good lines while they are busy, and the two
// presentation switchers, 31 and 50 reads a round): the other
// reads once in this many seconds, a few each round (pollDue)
export const SLOW_EVERY = 60;

export class LinkError extends Error {}

// the box took this On / Off: kept for a switch it gives no reading of, so the next "toggle" is the other one (defs.js nowOf)
const took = (box, ctl, value) => { if (ctl.kind === "toggle") (box.told ??= {})[ctl.name] = value; };

// Stepping a level up or down (Companion's Up / Down, the Stream Deck plugin's dial and its Up / Down keys): the step counts from
// what the box says, never from the bottom of the range. A level the reads leave out is asked just before the first step (before,
// one step up from 50 sent 1); steps that follow count from the level just set, and after REST_MS without one the box is asked
// again, because somebody else may have moved it. No number = an error, nothing sent.
export const REST_MS = 3000;
class Levels {
  // the next level: next(level now) -> the value to send. The caller sends it with set()
  async step(ctl, next) {
    const all = (this.levels ??= new Map());
    let k = all.get(ctl.name);
    if (!k || (k.asking === undefined && Date.now() - k.at > REST_MS)) {
      k = { v: null, at: 0, asking: this.askLevel(ctl) };
      all.set(ctl.name, k);
    }
    if (k.asking) {
      try { const v = await k.asking; if (k.v === null) k.v = v; } catch (e) { if (all.get(ctl.name) === k) all.delete(ctl.name); throw e; }
      k.asking = undefined;
    }
    const v = next(k.v);
    k.v = v; k.at = Date.now();
    all.set(ctl.name, k);
    return v;
  }
  // the level as last set here, while steps still count from it; null after the rest
  stepped(ctl) { const k = this.levels && this.levels.get(ctl.name); return k && k.v !== null && Date.now() - k.at <= REST_MS ? k.v : null; }
  // set to a level outright, or a set that failed (null: not known any more)
  aim(ctl, v) { const all = (this.levels ??= new Map()); if (v === null) all.delete(ctl.name); else all.set(ctl.name, { v, at: Date.now() }); }
  async askLevel(ctl) {
    let said = "";
    if (ctl.key || ctl.event) { await this.poll(this.box.itself ? null : [ctl.key]); const v = this.box.reading(ctl); if (typeof v === "number") return v; }
    else {
      const cmd = this.box.levelAsk ? this.box.levelAsk(ctl) : null;
      if (!cmd) throw new LinkError("the box does not report this level, so it cannot be stepped: nothing sent. Set it to a level instead");
      let lines = this.box.cleanReply(await this.send(cmd), cmd);
      let v = this.box.levelIn(ctl, lines);
      if (v === null && lines.some((l) => /^\s*E00\b/.test(l))) {   // busy, or a stray E00 alone: asked once more
        await sleep(BUSY_RETRY);
        lines = this.box.cleanReply(await this.send(cmd), cmd);
        v = this.box.levelIn(ctl, lines);
      }
      if (v !== null) return v;
      said = lines[0] || "";
    }
    throw Object.assign(new LinkError(`the box did not say this level${said ? ` (${said})` : ""}: nothing sent`), { said });
  }
}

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
  // the box can close the line while we wait for its banner (a console that takes one client, busy with another): connect() has
  // returned, and there is no socket to write to.
  write(s) {
    if (!this.connected) return Promise.reject(new LinkError("the box closed the link"));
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

// a matrix with p.fast sends every answer to every open line, so another system's line can stand beside ours, or come first and
// end the wait. A route named in the answer is taken, whoever else was refused; else an E00 anywhere in it counts as ours.
// names: this box is known to name its routes, so an answer without ours is no yes: sent again like a refused one
const NAMED = /^input \d+ -> output \d+$/i;
export function ownAnswer(cmd, lines, names = false) {
  const m = /^s in (\d+) av out ([1-9]\d*)$/.exec(cmd), said = m && lines.find((l) => l.toLowerCase() === `input ${m[1]} -> output ${m[2]}`);
  if (said) return [said];
  return lines.some((l) => BUSY_RE.test(l)) || (m && names && lines.length) ? ["E00"] : lines;
}

// a box that sends everybody's traffic down every line (p.prompt): our own part of it, once it is whole: the command said back on a line of
// its own, then all up to the next prompt (a word or nothing, then ">", first on its line). "" = not there yet. The same command from another system gives the same answer
const lit = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
export function ownPart(raw, cmd) {
  const m = new RegExp(`(?:^|[\\n>])(${lit(cmd.trim())}[ ]*\\n(?:[^]*?\\n)??)[A-Z0-9]*>`, "i").exec(raw.replace(/[\r\0]/g, ""));
  return m ? m[1] : "";
}

export class Link extends Levels {
  // onEvent(ev): the unit's own word (a touch); onStatus(ok, why): the link's state for the connection's status
  constructor(box, host, port, { onEvent = null, onStatus = null } = {}) {
    super();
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
    // pollDue: read -> when it was last done; the next round reads everything; when the last round went; slow reads owed
    Object.assign(this, { readAt: new Map(), early: new Set(), soon: new Set(), whole: true, dueAt: 0, owed: 0 });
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
        const own = this.box.p.prompt && ownPart(c.buf, cmd);
        if (own) return own;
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

  // the round a timer asks for. A box with no p.fast: every read, as ever. Else its fast readings (routes, power) and only as
  // many of the others as it takes to have each about once a minute, the longest unread first. The first round, the round
  // after the box stopped answering and the round after a change with no reading of its own (a preset) read everything
  async pollDue(now = Date.now()) {
    const fast = this.box.p.fast;
    if (!fast || this.listens) return this.poll();
    const asks = this.box.asks(), quick = asks.filter((a) => fast.some((k) => a.keys.includes(k)) || a.keys.some((k) => this.soon.has(k)));
    const slow = asks.filter((a) => !quick.includes(a)).sort((a, b) => (this.readAt.get(a.cmd) || 0) - (this.readAt.get(b.cmd) || 0));
    const whole = this.whole;
    this.owed = whole ? 0 : Math.min(slow.length, this.owed + slow.length * (now - this.dueAt) / 1000 / SLOW_EVERY);
    const n = whole ? slow.length : Math.floor(this.owed + 1e-9);
    this.owed -= whole ? 0 : n;
    this.dueAt = now; this.whole = false; this.soon.clear();
    try { await this.pollAsks([...quick, ...slow.slice(0, n)]); }
    catch (e) { this.whole = true; throw e; }
  }

  // ask every read (or only those that report one of keys) and keep the readings; a box with nothing to read is kept
  // connected instead, so its events arrive and its link says whether it is there
  async poll(keys = null) {
    if (this.listens) {
      await this.c().lock.run(() => this.connect().catch((e) => { this.status(false, e.message); throw e; }));
      return;
    }
    await this.pollAsks(this.asksFor(keys));
  }

  async pollAsks(asks) {
    let silent = 0;
    for (const ask of asks) {
      const raw = await this.send(ask.cmd, ask);
      // refused while busy: still the longest unread, so it goes first next time. Once: refused again it waits its minute like the
      // others, or a line this box always refuses would take every turn from them
      if (this.busy(raw, ask.cmd) && !this.early.has(ask.cmd)) this.early.add(ask.cmd);
      else { this.early.delete(ask.cmd); this.readAt.set(ask.cmd, Date.now()); }
      if (!this.box.names && this.box.p.fast && this.box.cleanReply(raw, ask.cmd).some((l) => NAMED.test(l))) this.box.names = true;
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
      took(this.box, ctl, value);
      const key = ctl.key;
      if (!key) {   // no reading of its own: the next round reads what it can have moved (p.after), or everything (a preset)
        const moved = this.box.p.after && this.box.p.after[ctl.op];
        if (moved) moved.forEach((k) => this.soon.add(k)); else this.whole = true;
        return;
      }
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
    const out = [], named = !!box.p.fast && box.p.fast.includes("routes");   // the matrices only: a switcher with p.fast says the command back, so its own answer is known (core.js ownLines)
    for (const line of cmd.split(/\r?\n/).filter((x) => x.trim())) {
      let silentAgain = echo, got = [], raw = "";
      for (let k = 1; k <= BUSY_TRIES; k++) {
        raw = await this.sendHeld(line);
        got = box.cleanReply(raw, line);
        if (named) { got = ownAnswer(line, got, box.names); if (got.some((l) => NAMED.test(l))) box.names = true; }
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

/* ── a box on its own address (the Home Assistant integration's link.py BoxLink, in node) ──
 * One request per TCP connection to the box's web port (80), one in flight at a time; only core.js BoxItself's fixed requests.
 * The reply is in once its Content-Length of body has come, else when the box closes the connection; a chunked body (the
 * EXT-AVIP4K-KVM's web server) is joined. A set goes, then its read is asked again. */
const headEnd = (s) => { const i = s.indexOf("\r\n\r\n"); return i < 0 ? -1 : i + 4; };
export function httpWhole(s) {
  const i = headEnd(s);
  if (i < 0) return false;
  const m = /^content-length:\s*(\d+)\s*$/im.exec(s.slice(0, i));
  return !!m && Buffer.byteLength(s.slice(i), "latin1") >= +m[1];
}
// [code, body] (a chunked body joined); [0, ""] if it is not an HTTP reply
export function httpReply(s) {
  const m = /^HTTP\/1\.[01] (\d{3})/.exec(s), i = headEnd(s);
  if (!m || i < 0) return [0, ""];
  const head = s.slice(0, i);
  let body = s.slice(i);
  if (/^transfer-encoding:\s*chunked\s*$/im.test(head)) {
    let out = "", j = 0;
    for (;;) {
      const e = body.indexOf("\r\n", j);
      const n = e >= 0 ? parseInt(body.slice(j, e).split(";")[0], 16) : 0;
      if (!(n > 0)) break;
      out += body.slice(e + 2, e + 2 + n);
      j = e + 2 + n + 2;
    }
    body = out;
  } else {
    const cl = /^content-length:\s*(\d+)\s*$/im.exec(head);
    if (cl) body = Buffer.from(body, "latin1").subarray(0, +cl[1]).toString("latin1");
  }
  return [+m[1], Buffer.from(body, "latin1").toString("utf8")];
}
export class BoxLink extends Levels {
  constructor(box, host, port = null, { onStatus = null } = {}) {
    super();
    this.box = box;
    this.host = typeof host === "string" ? host.trim() : host;
    this.port = box.wire.port;   // always the box's own web port
    this.timeout = box.wire.timeout ?? 5;
    this.onStatus = onStatus;
    this.lock = new Lock();
    this.connected = false;
    this.log = [];   // [{sent, got}] the last requests, for a test and the debug log
  }
  status(ok, why = "") { if (this.onStatus) this.onStatus(ok, why); }
  pollDue() { return this.poll(); }
  async connect() { /* nothing is held open: each request is its own connection */ }
  close() { this.closed = true; this.connected = false; }
  request(path, body, ctype) {
    if (this.closed) return Promise.reject(new LinkError("the link was closed"));
    const raw = this.box.request(path, body, ctype);
    return this.lock.run(() => new Promise((resolve, reject) => {
      const chunks = [];
      let done = false;
      const s = net.createConnection({ host: this.host, port: this.port });
      const finish = (err) => {
        if (done) return;
        done = true; clearTimeout(t); s.destroy();
        const got = Buffer.concat(chunks).toString("latin1");
        this.log.push({ sent: raw, got }); if (this.log.length > 50) this.log.shift();
        const [code, text] = httpReply(got);
        if (code === 0) {
          this.connected = false; this.box.online = false;
          const why = `no answer from ${this.host}:${this.port}${err ? ` (${err})` : ""}`;
          this.status(false, why);
          reject(new LinkError(why));
          return;
        }
        resolve([code, text]);
      };
      const t = setTimeout(() => finish("timed out"), this.timeout * 1000);
      s.once("connect", () => s.write(Buffer.from(raw, "latin1")));
      s.on("data", (d) => { chunks.push(d); if (httpWhole(Buffer.concat(chunks).toString("latin1"))) finish(null); });
      s.once("end", () => finish(null));
      s.once("error", (e) => finish(e.code || e.message));
    }));
  }
  // ask every fixed read (or those named) and keep the readings
  async poll(keys = null) {
    for (const r of this.box.b.reads) {
      if (keys !== null && !keys.includes(r)) continue;
      const [code, text] = await this.request(...this.box.readOf(r));
      if (this.box.takeRead(r, code, text)) { this.box.online = this.connected = true; this.status(true); }
      else if (code !== 200) {
        this.box.online = this.connected = false;
        this.status(false, `no answer from the box (HTTP ${code})`);
        throw new LinkError(`no answer from the box (HTTP ${code})`);
      }
    }
  }
  // send a control's set (only its fixed request), then read back what it changed
  async set(ctl, value = null) {
    const [path, body, ctype, op] = this.box.setOf(ctl, value);
    const [code, text] = await this.request(path, body, ctype);
    const ok = this.box.takeSet(op, code, text);
    if (ok === null) throw new LinkError(`the box did not answer: ${ctl.label}`);
    this.box.online = this.connected = true;
    if (!ok) throw new LinkError(`refused: ${ctl.label}`);
    took(this.box, ctl, value);
    await this.poll(this.box.readsAfter(op));
  }
}
// the link for a box as set up (makeBox's): its own address, or the TCP link as before
export function makeLink(box, host, port, opts = {}) {
  return box.itself ? new BoxLink(box, host, port, opts) : new Link(box, host, port, opts);
}
