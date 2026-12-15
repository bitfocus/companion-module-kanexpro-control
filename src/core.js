// What a KanexPro box sends and reads, from its profile.
// Plain JavaScript with no Companion import, so it runs anywhere (a test runs it on its own). It is the Box of the
// Home Assistant integration's core.py, line for line: the same command formatting, reply cleaning, reply
// patterns, readings and controller GET STATUS reader. The profile is the same file the Home
// Assistant integration ships for the box.
export const PROMPT_RE = /^[A-Z][A-Z0-9]*>/;
const BUSY_LINE = /^\s*E00\s*$|try again/i;   // a busy answer (E00, "please try again later"): a busy box has not stopped reporting anything

// a Python pattern as a JavaScript RegExp: Python's leading inline flags ("(?i)...") become JavaScript flags
export function pyRegExp(src, extra = "") {
  let flags = "";
  const fm = /^\(\?([aiLmsux]+)\)/.exec(src);
  if (fm) { flags = [...new Set(fm[1].replace(/[aLux]/g, ""))].join(""); src = src.slice(fm[0].length); }
  return new RegExp(src, flags + extra);
}

// a reply pattern, matched line by line: m = any line; a0 = the first line only; a1 = the last line only
export class Pattern {
  constructor(spec, box = null) {
    let src = spec.re;
    if (box !== null && box !== undefined) src = src.split("{box}").join(box);
    this.src = src;
    this.re = pyRegExp(src);   // a table read's pattern may open with Python's inline flags
    this.reg = pyRegExp(src, "g");
    this.names = spec.names || [];
    this.m = spec.m === undefined ? true : spec.m;
    this.a0 = !!spec.a0;
    this.a1 = !!spec.a1;
  }
  caps(mt) {
    const out = {};
    for (let k = 1; k < mt.length; k++) {
      const val = mt[k];
      if (val === undefined || val === null) continue;
      out["#" + k] = val;
      const name = this.names[k - 1];
      if (name) out[name] = val;
    }
    return out;
  }
  *lines(lines) {
    for (let i = 0; i < lines.length; i++) {
      if (this.m || ((!this.a0 || i === 0) && (!this.a1 || i === lines.length - 1))) yield lines[i];
    }
  }
  first(lines) {
    for (const line of this.lines(lines)) {
      const mt = this.re.exec(line);
      if (mt) return this.caps(mt);
    }
    return null;
  }
  all(lines) {
    const out = [];
    for (const line of this.lines(lines)) {
      this.reg.lastIndex = 0;
      let mt;
      while ((mt = this.reg.exec(line)) !== null) {
        out.push(this.caps(mt));
        if (mt[0] === "") this.reg.lastIndex++;
      }
    }
    return out;
  }
}

// drop a Telnet console's option bytes (never answered); bytes in, bytes out
export function untelnet(buf) {
  const out = [];
  for (let i = 0; i < buf.length; i++) {
    const b = buf[i];
    if (b !== 0xff) { out.push(b); continue; }
    const n = buf[i + 1];
    if (n === 0xff) { out.push(0xff); i++; continue; }
    if (n === 0xfa) {   // subnegotiation: up to IAC SE
      let j = i + 2;
      while (j < buf.length - 1 && !(buf[j] === 0xff && buf[j + 1] === 0xf0)) j++;
      i = j + 1; continue;
    }
    if (n >= 0xfb && n <= 0xfe) { i += 2; continue; }
    if (n >= 0xf0 && n <= 0xf9) { i += 1; continue; }
    out.push(b);
  }
  return Buffer.from(out);
}

export function atoi(s) {
  s = String(s).trim();
  return /^[+-]?\d+$/.test(s) ? parseInt(s, 10) : null;
}

const norm = (x) => x.toLowerCase().replace(/[!.]+$/, "").replace(/\s+/g, "");

export function choiceOf(raw, choices, base) {
  const v = norm(raw);
  if (v === "") return null;
  if (/^[+-]?\d+$/.test(v)) {
    const n = parseInt(v, 10);
    return base <= n && n < base + choices.length ? n : null;
  }
  const fits = [(c) => c === v, (c) => c.startsWith(v) || v.startsWith(c), (c) => c.includes(v)];
  for (const fit of fits) {
    const found = [];
    choices.forEach((c, i) => { if (fit(norm(c))) found.push(i); });
    if (found.length > 1) return null;
    if (found.length) return found[0] + base;
  }
  return null;
}

const isInt = (v) => typeof v === "number" && Number.isInteger(v);
const putSpec = (x) => ({ ...x, ...(x.on ? { on_pat: pyRegExp(x.on) } : {}) });

export class Box {
  // box_number: its number in its controller's list (a box driven through its controller); role 'dec' / 'enc'
  constructor(profile, boxNumber = null, role = null) {
    this.p = profile;
    this.wire = profile.wire;
    this.ops = profile.ops;
    this.role = role || (this.wire.set_as ? "dec" : null);
    this.boxn = null;
    if (this.wire.box) {
      const n = parseInt(boxNumber || 0, 10) || 0;
      this.boxn = n >= 1 ? String(n).padStart(this.wire.box_pad || 1, "0") : "0";
    }
    this.refuse = new Pattern(profile.refuse);
    this.qs = profile.qs.map((q0) => {
      const q = { ...q0 };
      if (q.re) q.pat = new Pattern(q.re, this.boxn);
      if (q.on) q.on_pat = pyRegExp(q.on);
      if (q.kind === "table") {
        q.rows = (q.rows || []).map((r) => ({ ...r, pat: new Pattern(r.re), put: r.put.map(putSpec) }));
        q.next = (q.next || []).map((r) => ({ ...r, after_pat: new Pattern(r.after), pat: new Pattern(r.re), put: r.put.map(putSpec) }));
      }
      return q;
    });
    this.events = (profile.events || []).map((e) => ({ ...e, pat: new Pattern(e.re) }));
    this.state = {};
    this.ctlSeen = null;
    this.ebuf = "";
  }

  // ---- what this box offers ----
  ctls() { return this.p.ctls.filter((c) => !c.role || c.role === this.role); }
  asks() { return this.p.asks.map((a) => ({ ...a, cmd: this.boxed(a.cmd) })); }
  boxed(cmd) { return this.boxn !== null ? cmd.split("{box}").join(this.boxn) : cmd; }

  // ---- sending ----
  // the command for an op and its values, exactly as the driver table writes it (without the line ending)
  fmt(opName, args) {
    const o = this.ops[opName];
    let cmd = o.Cmd;
    for (const a of o.Args) {
      const v = args[a.Name];
      let t;
      if (a.Text) {
        t = v === null || v === undefined ? "" : String(v);
        if (/[\r\n]/.test(t)) throw new Error(`${opName}: the words must be one line`);
        if (t.length > (a.Max || 20)) throw new Error(`${opName}: at most ${a.Max || 20} characters`);
        if (t === "") t = " ";
      } else if (a.Bool) {
        const b = v === true || v === 1;
        t = (b ? a.On : a.Off) || (b ? "1" : "0");
      } else {
        const n = typeof v === "number" ? Math.trunc(v) : parseInt(v, 10);
        if (!Number.isFinite(n)) throw new Error(`${opName}: ${a.Name} is not a number`);
        if (n < a.Lo || n > a.Hi) throw new Error(`${opName}: ${a.Name} out of range`);
        t = a.Words ? a.Words[n - a.Lo] : String(n + (a.Add || 0));
      }
      cmd = cmd.split("{" + a.Name + "}").join(t);
    }
    cmd = this.boxed(cmd);
    if (cmd.includes("{")) throw new Error(`${opName}: not something this device does`);
    return cmd;
  }

  command(ctl, value = null) {
    const args = { ...(ctl.fixed || {}) };
    if (ctl.kind === "toggle") args[ctl.value] = !!value;
    else if (ctl.kind === "knob") args[ctl.value] = Math.round(Number(value));
    else if (ctl.kind === "words") args[ctl.value] = value;
    else if (ctl.kind === "combo") {
      const i = ctl.choices.indexOf(value);
      if (i < 0) throw new Error(`${value}: no such choice`);
      args[ctl.value] = i + ctl.lo;
    }
    return this.fmt(ctl.op, args);
  }

  // ---- replies ----
  // the lines that answer cmd: after our own last echo up to the next prompt; with no echo, all of it (core.py own_lines)
  static ownLines(raw, cmd) {
    const lines = raw.replace(/\r/g, "").split("\n");
    const want = cmd.trim().toLowerCase();
    const bare = (t) => {
      t = t.trim();
      while (t.startsWith(">")) t = t.slice(1).trim();
      const mt = PROMPT_RE.exec(t);
      return (mt ? t.slice(mt[0].length) : t).trim();
    };
    const echo = [];
    lines.forEach((line, i) => { if (want && bare(line).toLowerCase() === want) echo.push(i); });
    if (!echo.length) return lines;
    const out = [];
    for (const line of lines.slice(echo[echo.length - 1] + 1)) {
      if (PROMPT_RE.test(line.trim().replace(/^>+/, "").trim())) break;
      out.push(line);
    }
    return out;
  }

  cleanReply(raw, cmd) {
    const out = [];
    for (const line of Box.ownLines(raw, cmd)) {
      let t = line.trim();
      while (t.startsWith(">")) t = t.slice(1).trim();
      if (this.wire.prompts) {
        let mt;
        while ((mt = PROMPT_RE.exec(t))) t = t.slice(mt[0].length).trim();
      }
      if (t && t.toLowerCase() !== cmd.toLowerCase()) out.push(t);
    }
    return out;
  }

  refused(lines) { return !lines.length || this.refuse.first(lines) !== null; }

  // every read the ask carries has its line (an early end to the reply window)
  complete(ask, raw) {
    const lines = this.cleanReply(raw, ask.cmd);
    if (lines.length && this.refuse.first(lines) !== null) return true;
    const want = new Set(), got = new Set();
    for (const qn of ask.qs) {
      const q = this.qs[qn.q - 1];
      if (q.kind === "ctl") return false;
      if (q.join) {
        const k = `${q.key}|${qn.n}`;
        want.add(k);
        if (q.pat.first([lines.join(" ")]) !== null) got.add(k);
        continue;
      }
      if (q.kind === "table") { if (!this.tableDone(q, lines)) return false; continue; }
      if (q.kind === "inout") { if (q.pat.all(lines).length < this.p.outputs.length) return false; }
      else if (q.pat.first(lines) === null) return false;
    }
    for (const k of want) if (!got.has(k)) return false;
    return true;
  }

  value(q, raw) {
    raw = (raw || "").trim();
    if (q.as === "int") {
      const n = atoi(raw ? (raw + " x").split(/\s+/)[0] : "");
      return n === null ? null : n + (q.add || 0);
    }
    if (q.as === "choice") return choiceOf(raw, q.choices, q.base || 0);
    if (q.as === "bool") return q.on_pat.test(raw);
    return raw;
  }

  put(key, k, v) {
    if (k === null || k === undefined) { this.state[key] = v; return; }
    if (typeof this.state[key] !== "object" || this.state[key] === null) this.state[key] = {};
    this.state[key][k] = v;
  }

  // read one ask's reply into the readings
  read(ask, raw) {
    const lines = this.cleanReply(raw, ask.cmd);
    if (this.refused(lines)) { if (lines.length && !BUSY_LINE.test(lines.join("\n"))) this.forget(ask); return; }
    for (const qn of ask.qs) this.parse(this.qs[qn.q - 1], qn.n, lines);
  }

  // only one ask reads this key (so its reply is the key's whole answer)
  soleAsk(key) {
    if (!this._askCount) {
      this._askCount = {};
      for (const a of this.p.asks || []) for (const k of a.keys || []) this._askCount[k] = (this._askCount[k] || 0) + 1;
    }
    return this._askCount[key] === 1;
  }

  // the box answered this ask with a refusal (not silence, not busy): it no longer reports these readings (a PBP setting
  // once the layout is back to PIP), so the last ones are dropped rather than shown as if they were still true
  forget(ask) {
    for (const qn of ask.qs) {
      const q = this.qs[qn.q - 1];
      if (q.kind === "ctl") continue;
      const keys = q.kind === "table" ? q.rows.concat(q.next).flatMap((r) => r.put.map((x) => x.key)) : [q.key];
      for (const key of keys) {
        if (q.kind === "each" && this.state[key] && typeof this.state[key] === "object") delete this.state[key][String(qn.n)];
        else delete this.state[key];
      }
    }
  }

  parse(q, n, lines) {
    const kind = q.kind;
    if (kind === "ctl") return this.ctlRead(q, lines);
    if (kind === "table") return this.tableRead(q, lines);
    if (kind === "inout") {
      for (const c of q.pat.all(lines)) {
        const i = atoi(c.in ?? ""), o = atoi(c.out ?? "");
        if (i !== null && o !== null && o >= 1 && o <= this.p.outputs.length) this.put(q.key, String(o), i);
      }
    } else if (kind === "iv") {
      const got = {};
      for (const c of q.pat.all(lines)) {
        const v = this.value(q, c.v);
        if (v !== null && "i" in c) got[c.i.replace(/^0+/, "")] = v;
      }
      // one read lists the whole key (5x1 "r window 0 in" lists only the windows the layout has): what it no longer lists is
      // dropped, not kept from an earlier layout. A key that several reads fill keeps merging.
      if (Object.keys(got).length && this.soleAsk(q.key)) this.state[q.key] = got;
      else for (const [k, v] of Object.entries(got)) this.put(q.key, k, v);
    } else {
      if (q.join) lines = [lines.join(" ")];
      const c = q.pat.first(lines);
      if (c && c[q.first] !== undefined) {
        const v = this.value(q, c[q.first]);
        if (v !== null) this.put(q.key, kind === "each" ? String(n) : null, v);
      }
    }
  }

  // ---- a table read (kind "table"): one reply, several readings ----
  *tableRows(q, lines) {
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      for (const r of q.rows) {
        const c = r.pat.first([line]);
        if (c && c[r.idx] !== undefined) yield [c[r.idx].replace(/^0+/, "") || "0", r.put, c];
      }
      for (const r of q.next) {
        if (r.after_pat.first([line]) === null) continue;
        const nxt = lines.slice(i + 1).find((x) => x.trim());
        const c = nxt !== undefined ? r.pat.first([nxt]) : null;
        if (c) yield [null, r.put, c];
      }
    }
  }

  tableDone(q, lines) {
    const got = [...this.tableRows(q, lines)];
    const rows = new Set(got.filter(([k]) => k !== null).map(([k]) => k));
    const heads = got.filter(([k]) => k === null).length;
    return (!q.rows.length || rows.size >= this.p.outputs.length) && heads >= q.next.length;
  }

  tableRead(q, lines) {
    for (const [k, puts, c] of this.tableRows(q, lines)) {
      for (const x of puts) {
        const raw = c[x.from];
        if (raw === undefined) continue;
        const v = this.value({ as: x.as, on_pat: x.on_pat, add: x.add, choices: x.choices, base: x.base }, raw);
        if (v !== null) this.put(x.key, k, v);
      }
    }
  }

  // ---- a controller's GET STATUS: a row per encoder and decoder, by its 3-digit number ----
  static onOff(a, b) {
    a = (a || "").toLowerCase();
    b = b ? b.toLowerCase() : null;
    if (!["on", "off"].includes(a) || (b !== null && !["on", "off"].includes(b))) return [null, null];
    return [a === "on", b === null ? null : b === "on"];
  }

  static ctlRows(lines) {
    const R = { enc: {}, dec: {}, ne: 0, nd: 0 };
    let sec = "";
    for (const ln of lines) {
      const low = ln.toLowerCase();
      let mt;
      if (/^enc\s+type/.test(low)) sec = "enc";
      else if (/^dec\s+type/.test(low)) sec = "dec";
      else if (/^in\s+edid\s+ip/.test(low)) sec = "in";
      else if (/^out\s+fromin\s+ip/.test(low)) sec = "out";
      else if (/^(lan\s+dhcp|usb2\.0\s+|telnet\s+ssh|domain\s*name)/.test(low)) sec = "";
      else if (sec === "enc" || sec === "in") {
        mt = sec === "enc"
          ? /^(\d\d\d)\s+[gG][eE][nN]\s*\d\s+\S+\s+[\d.]+\s+([A-Za-z]+)\s*\/\s*([A-Za-z]+)/.exec(ln)
          : /^(\d\d\d)\s+\S+\s+[\d.]+\s+([A-Za-z]+)\s*\/\s*([A-Za-z]+)/.exec(ln);
        if (mt) {
          const [on, sig] = Box.onOff(mt[2], mt[3]);
          if (on !== null && sig !== null) R.enc[parseInt(mt[1], 10)] = { online: on, signal: sig };
        }
      } else if (sec === "dec" || sec === "out") {
        let ident = null, frm = null, a = null, b = null;
        if (sec === "dec") {
          mt = /^(\d\d\d)\s+[gG][eE][nN]\s*\d\s+(\S+)\s+[\d.]+\s+([A-Za-z]+)\s*\/\s*([A-Za-z]+)\s+\S+\s+\S+/.exec(ln);
          if (mt) [, ident, frm, a, b] = mt;
        } else {
          mt = /^(\d\d\d)\s+(\S+)\s+[\d.]+\s+([A-Za-z]+)\s*\/\s*([A-Za-z]+)\s+\S+\s+\S+/.exec(ln);
          if (mt) [, ident, frm, a, b] = mt;
          else {
            mt = /^(\d\d\d)\s+(\S+)\s+[\d.]+\s+([A-Za-z]+)\s+\S+\s+\S+/.exec(ln);
            if (mt) [, ident, frm, a] = mt;
          }
          if (frm !== null && !(/^\d\d\d$/.test(frm) || /^-+$/.test(frm))) ident = null;
        }
        const [on, hdmi] = Box.onOff(a, b);
        if (ident && on !== null) {
          const src = /^\d+$/.test(frm) ? parseInt(frm, 10) : 0;
          R.dec[parseInt(ident, 10)] = { source: src > 0 ? src : null, online: on, hdmi: hdmi === null ? on : hdmi };
        }
      }
    }
    R.ne = Object.keys(R.enc).length; R.nd = Object.keys(R.dec).length;
    return R;
  }

  ctlRead(q, lines) {
    if (q.role && q.role !== this.role) return;
    const R = Box.ctlRows(lines);
    this.ctlSeen = R;
    const what = q.ctl;
    if (what === "routes") {
      for (const [ident, d] of Object.entries(R.dec)) {
        const n = parseInt(ident, 10);
        if (n >= 1 && n <= this.p.outputs.length) this.put(q.key, String(n), d.source || 0);
      }
    } else if (what === "count") {
      this.put(q.key, null, `${R.ne} encoder${R.ne === 1 ? "" : "s"}, ${R.nd} decoder${R.nd === 1 ? "" : "s"}`);
    } else {
      const [side, f] = what.split(".");
      const row = R[side][parseInt(this.boxn || "0", 10)];
      if (f === "source") this.put(q.key, null, row === undefined ? null : (row.source || 0));
      else this.put(q.key, null, (row || {})[f] === true);
    }
  }

  // ---- what the unit says on its own (a touch panel's touches) ----
  eventData(chunk) {
    if (!this.events.length) return [];
    this.ebuf += chunk.replace(/\r/g, "");
    const out = [];
    let i;
    while ((i = this.ebuf.indexOf("\n")) >= 0) {
      const line = this.ebuf.slice(0, i).trim();
      this.ebuf = this.ebuf.slice(i + 1);
      if (line) { const e = this.onLine(line); if (e) out.push(e); }
    }
    if (this.ebuf.length > 4096) this.ebuf = "";
    return out;
  }

  onLine(line) {
    for (const e of this.events) {
      const c = e.pat.first([line]);
      if (c === null) continue;
      const ev = { line, what: e.what };
      if (e.do === "led") {
        const name = e.ctl.split("{i}").join(c.i || "");
        this.state["@" + name] = c.v === e.on_word;
        Object.assign(ev, { control: name, pressed: this.state["@" + name] });
      } else if (e.do === "pulse") ev.control = e.ctl;
      else if (e.do === "text") { this.state["@" + e.ctl] = c.v || ""; Object.assign(ev, { control: e.ctl, value: c.v || "" }); }
      else if (e.do === "put") {
        const v = this.value({ as: e.as, choices: e.choices, base: 0 }, c.v);
        if (v !== null) this.put(e.key, null, v);
        Object.assign(ev, { key: e.key, value: v });
      }
      if (this.p.event_last) this.state["@" + this.p.event_last] = line;
      return ev;
    }
    return null;
  }

  // ---- a control's reading (what its variable / feedback shows) ----
  reading(ctl) {
    if (ctl.event) return this.state["@" + ctl.name] ?? null;
    const key = ctl.key;
    if (!key || !(key in this.state)) return null;
    if (ctl.all) {
      const m = typeof this.state[key] === "object" && this.state[key] ? this.state[key] : {};
      const ks = Object.keys(m).sort((x, y) => (/^-?\d+$/.test(x) ? +x : 0) - (/^-?\d+$/.test(y) ? +y : 0));
      return ks.map((i) => {
        let x = m[i];
        if (ctl.choices && isInt(x) && x - ctl.lo >= 0 && x - ctl.lo < ctl.choices.length) x = ctl.choices[x - ctl.lo];
        return `${i}: ${x}`;
      }).join(", ");
    }
    let v = this.state[key];
    if (ctl.idx !== undefined && ctl.idx !== null) v = typeof v === "object" && v ? v[String(ctl.idx)] : null;
    if (v === null || v === undefined) return null;
    const kind = ctl.kind;
    if (kind === "knob") return typeof v === "number" ? v : null;
    if (kind === "toggle" || kind === "led") return v === true;
    if (kind === "combo") return isInt(v) && v - ctl.lo >= 0 && v - ctl.lo < ctl.choices.length ? ctl.choices[v - ctl.lo] : null;
    if (typeof v === "boolean") return v ? "true" : "false";
    return String(v);
  }
}

