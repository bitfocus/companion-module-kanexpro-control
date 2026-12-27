// The Dante bridges (profile "bridge"): their line and their presses. Only main.js uses this file; every other model keeps link.js and
// defs.js sendAction as they are. What these boxes do that the others don't:
//   - every answer, and every letter typed, goes to every open line: only what stands between our own command said back and the
//     box's next prompt is ours. With no such part there is no answer, however much came down the line;
//   - in standby everything is answered "Power: off", going to standby too;
//   - most levels and mutes are in no reading, and the 8x8 and 16x16 have 64 and 144 reads a round.
import { Link, LinkError, SETTLE } from "./link.js";
import { actionValue, nowOf } from "./defs.js";

const sleep = (s) => new Promise((r) => setTimeout(r, s * 1000));
const lit = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const STANDBY_LINE = /^\s*Power:\s*off\s*$/i, REFUSED_NOW = /^\s*E00\b/;
export const FIRST = "the box is in standby: press Power On first";
export const AGAIN_TRIES = 2, AGAIN = 1.0;   // a refused change goes again: twice at most, a second apart
export const READ_GAP = 0.3;                 // a round's reads start this far apart, and a press goes between them
export const ANSWER_CAP = 5.0;               // the longest one command holds the line, whatever others say on it

// a command said back; the box's own words start with a capital ("Set master member: 11")
const OTHERS = /^ *(?:(?:get|set) |(?:status|help) *$|power (?:on|off) *$)/m;

// our own part of what came down the line: { text, whole }. whole = up to the box's prompt (its name, then ">", first on its line).
// Not whole (yet): only finished lines, so a level cut in the middle of its number is never read. null = our command was not said back
export function ownText(raw, cmd) {
  const t = raw.replace(/[\r\0]/g, ""), said = new RegExp(`(?:^|[\\n>])[ ]*(${lit(cmd.trim())}[ ]*\\n)`, "i").exec(t);
  if (!said) return null;
  const rest = t.slice(said.index + said[0].length), end = /^(?:[A-Z0-9][A-Z0-9-]*)?>/im.exec(rest);
  const text = end ? rest.slice(0, end.index) : rest.slice(0, rest.lastIndexOf("\n") + 1);
  // another system's command before any prompt: ours had no answer, and what follows is theirs
  if (OTHERS.test(text)) return { text: said[1], whole: true };
  return { text: said[1] + text, whole: !!end };
}

export const isStandbyPress = (ctl) => ctl.op === "power" && !!ctl.fixed && ctl.fixed.on === false;
const asleep = (lines) => lines.length > 0 && STANDBY_LINE.test(lines[0]);

export class BridgeLink extends Link {
  async sendRaw(cmd, ask, first) {
    await this.connect();
    const c = this.c(), t0 = Date.now(), quiet = Math.max(this.wire.timeout ?? 1.5, first || 0);
    c.buf = ""; c.asker = this; c.flag = false;
    let own = null;
    try {
      await c.write(cmd + this.wire.end);
      for (;;) {
        const left = Math.min(quiet, Math.max(ANSWER_CAP, quiet) - (Date.now() - t0) / 1000);
        const got = left > 0 && await c.wait(left);
        own = ownText(c.buf, cmd);
        if (!got || !c.connected || (own && own.whole)) break;
      }
    } catch (e) {
      c.drop();
      throw e instanceof LinkError ? e : new LinkError(e.message);
    } finally {
      c.asker = null;
    }
    c.buf = "";
    if (!c.connected && !own) { c.drop(); throw new LinkError("the box closed the link"); }
    const raw = own ? own.text : "", lines = this.box.cleanReply(raw, cmd);
    if (lines.length) {
      if (this.asleep && !asleep(lines)) this.whole = true;   // awake again: the next round reads everything
      this.asleep = asleep(lines);
    }
    return raw;
  }

  // a round's reads (the only ones sent with their ask) are spaced out; the line is free in between
  async send(cmd, ask = null, first = null) {
    if (ask) {
      const wait = (this.nextRead || 0) - Date.now();
      if (wait > 0) await sleep(wait / 1000);
      this.nextRead = Date.now() + READ_GAP * 1000;
    }
    return super.send(cmd, ask, first);
  }

  // p.slow: the readings outside p.fast once in that many minutes (the 16x16's 136 of them), not every minute
  pollDue(now = Date.now()) { return super.pollDue(now / (this.box.p.slow || 1)); }

  // "E00 command format incorrect" as the whole answer to a read: refused now, so it goes first next time
  busy(raw, cmd) { const l = this.box.cleanReply(raw, cmd); return l.length > 0 && REFUSED_NOW.test(l[0]); }

  // the one read that reports this control: its own output, input or group, not all of them
  ownAsks(ctl) {
    return this.asksFor([ctl.key]).filter((a) => a.qs.some((qn) => this.box.qs[qn.q - 1].key === ctl.key && (ctl.idx === undefined || ctl.idx === null || Number(qn.n) === Number(ctl.idx))));
  }

  // asked just before a step or a toggle, never taken from an earlier round. find(lines) -> what they say, or null. No answer = an error
  async askNow(cmd, ctl, find) {
    let lines = [];
    for (let k = 0; k < 2; k++) {
      if (k) await sleep(AGAIN);
      lines = this.box.cleanReply(await this.send(cmd), cmd);
      if (asleep(lines)) throw new LinkError(FIRST);
      const v = find(lines);
      if (v !== null) return v;
      if (!lines.length || !REFUSED_NOW.test(lines[0])) break;   // only a refusal is asked once more
    }
    throw new LinkError(`the box did not say this ${ctl.kind === "knob" ? "level" : "setting"}${lines.length ? ` (${lines[0]})` : ""}: nothing sent`);
  }
  askLevel(ctl) {
    const cmd = ctl.key ? (this.ownAsks(ctl)[0] || {}).cmd : this.box.levelAsk(ctl);
    if (!cmd) return Promise.reject(new LinkError("the box does not report this level, so it cannot be stepped: nothing sent. Set it to a level instead"));
    return this.askNow(cmd, ctl, (lines) => this.box.levelIn(ctl, lines));
  }
  // On (true) or Off (false) now; null = the box has no question for it
  async askSwitch(ctl) {
    if (ctl.key) {
      const ask = this.ownAsks(ctl)[0];
      return this.askNow(ask.cmd, ctl, (lines) => {
        if (this.box.refused(lines)) return null;
        this.box.forget(ask); ask.qs.forEach((qn) => this.box.parse(this.box.qs[qn.q - 1], qn.n, lines));
        return this.box.reading(ctl);
      });
    }
    const m = /^set( (output|input) \{(out|in)\} mute) \{on\}$/.exec(this.box.ops[ctl.op].Cmd);
    if (!m) return null;
    return this.askNow("get" + m[1].replace(/\{\w+\}/, ctl.fixed[m[3]]), ctl, (lines) => {
      const said = lines.map((l) => /\bmute:\s*(on|off)\s*$/i.exec(l)).find(Boolean);
      return said ? said[1].toLowerCase() === "on" : null;
    });
  }

  // a change: its answer is the box's own. once: a step or a toggle, never sent a second time
  async set(ctl, value = null, { once = false } = {}) {
    const box = this.box, cmd = box.command(ctl, value);
    return this.c().lock.run(async () => {
      for (let k = 0; ; k++) {
        const lines = box.cleanReply(await this.sendHeld(cmd), cmd);
        if (asleep(lines)) { if (isStandbyPress(ctl)) break; throw new LinkError(FIRST); }
        // a silent box may have taken it: said, not sent again. Waking up can take longer than the answer is waited for
        if (!lines.length) { if (ctl.op === "power") break; if (ctl.key) this.soon.add(ctl.key); throw new LinkError(`the box did not answer: ${cmd}`); }
        if (box.refuse.first(lines) === null) break;
        if (once || k >= AGAIN_TRIES || !REFUSED_NOW.test(lines[0])) throw new LinkError(`refused: ${cmd}`);
        await sleep(AGAIN);
      }
      if (ctl.kind === "toggle") (box.told ??= {})[ctl.name] = value;
      if (!ctl.key) {   // no reading of its own: the next round reads what it can have moved (p.after), or everything (a preset)
        const moved = box.p.after && box.p.after[ctl.op];
        if (moved) moved.forEach((key) => this.soon.add(key)); else this.whole = true;
        return;
      }
      await sleep(SETTLE);
      for (const ask of this.ownAsks(ctl)) {
        let raw = await this.sendHeld(ask.cmd, ask);
        if (this.busy(raw, ask.cmd)) { await sleep(AGAIN); raw = await this.sendHeld(ask.cmd, ask); }
        if (raw.trim()) box.read(ask, raw);
      }
    });
  }

  // presses of one control, one after the other: a second Toggle asks after the first one is done
  inTurn(ctl, fn) {
    const all = (this.turns ??= new Map()), p = (all.get(ctl.name) || Promise.resolve()).then(fn);
    all.set(ctl.name, p.catch(() => {}));
    return p;
  }
}

// a press on a bridge: what an action's options send (defs.js actionValue), a step or a Toggle from what the box says now
export async function bridgeAction(box, link, ctl, options) {
  if (ctl.kind === "toggle" && options.do === "toggle") {
    return link.inTurn(ctl, async () => {
      const now = await link.askSwitch(ctl), value = actionValue(ctl, options, now === null ? nowOf(box, ctl) : now);
      await link.set(ctl, value, { once: true });
      return value;
    });
  }
  const steps = ctl.kind === "knob" && ["up", "down"].includes(options.do);
  const value = steps ? await link.step(ctl, (now) => actionValue(ctl, options, now)) : actionValue(ctl, options);
  if (ctl.kind === "knob" && !steps) link.aim(ctl, value);
  try { await link.set(ctl, value, { once: steps }); } catch (e) { if (ctl.kind === "knob") link.aim(ctl, null); throw e; }
  return value;
}
