// Companion's actions, feedbacks, variables and presets for one box, from its controls (core.js Box.ctls()), and
// actionValue(): the value an action's options send. No Companion import: main.js wraps these into the module's
// definitions, and a test calls actionValue() so a Stream Deck button's own options are what gets tested.
//   combo (a route, a choice)  -> action with a dropdown; boolean feedback "shows <choice>"; variable
//   toggle                      -> action On / Off / Toggle; boolean feedback; variable
//   knob (a level)              -> action Set / Up / Down (a step = 1/20 of the range); variable
//   trigger (a one-shot)        -> action with no options
//   words (a panel's text)      -> action with a text field
//   led / text (a reading)      -> variable (+ boolean feedback for a led)
export const rgb = (r, g, b) => ((r & 255) << 16) | ((g & 255) << 8) | (b & 255);
const WHITE = rgb(255, 255, 255), BLACK = rgb(0, 0, 0), ON_BG = rgb(0, 153, 51);

export const SENDS = ["combo", "toggle", "knob", "trigger", "words"];
const id = (ctl) => ctl.name.replace(/[^A-Za-z0-9_]/g, "_");
export const actionId = id;
export const feedbackId = (ctl) => "is_" + id(ctl);
export const readable = (ctl) => !!(ctl.key || ctl.event);
export const stepOf = (ctl) => Math.max(1, Math.round((ctl.max - ctl.min) / 20));

const choiceOpts = (ctl) => ctl.choices.map((c) => ({ id: c, label: c }));

// what a toggle turns round: the box's reading, or, for a switch the box gives no reading of (the AVoIP controllers' decoder
// mute), what was last sent and taken; with neither, null (a toggle then sends On)
export function nowOf(box, ctl) {
  const r = box.reading(ctl);
  return r === null || r === undefined ? (ctl.kind === "toggle" && box.told ? box.told[ctl.name] ?? null : null) : r;
}
// the action's options -> what it sends: { value } for Box.command(ctl, value); Error for options it may not send
export function actionValue(ctl, options = {}, reading = null) {
  switch (ctl.kind) {
    case "combo":
      if (!ctl.choices.includes(options.value)) throw new Error(`${ctl.label}: no such choice ${options.value}`);
      return options.value;
    case "toggle":
      if (options.do === "on") return true;
      if (options.do === "off") return false;
      if (options.do === "toggle") return reading !== true;
      throw new Error(`${ctl.label}: on, off or toggle`);
    case "knob": {
      const clamp = (n) => Math.min(ctl.max, Math.max(ctl.min, Math.round(n)));
      if (options.do === "set") {
        const n = Number(options.value);
        if (!Number.isFinite(n)) throw new Error(`${ctl.label}: a number`);
        return clamp(n);
      }
      if (typeof reading !== "number") throw new Error(`${ctl.label}: its level is not known, nothing sent`);   // never from the bottom of the range
      const base = reading;
      if (options.do === "up") return clamp(base + stepOf(ctl));
      if (options.do === "down") return clamp(base - stepOf(ctl));
      throw new Error(`${ctl.label}: set, up or down`);
    }
    case "words": return String(options.value ?? "");
    case "trigger": return null;
    default: throw new Error(`${ctl.label}: nothing to send`);
  }
}

// what an action's options send: actionValue, and a step up or down from what the box says (link.js Levels), asked first when
// there is no reading. set = how it is sent (the Stream Deck plugin's own way in standby)
export async function sendAction(box, link, ctl, options, set = (c, v) => link.set(c, v)) {
  const steps = ctl.kind === "knob" && ["up", "down"].includes(options.do);
  const seen = steps ? box.reading(ctl) : null;
  const value = steps && typeof seen !== "number" ? await link.step(ctl, (now) => actionValue(ctl, options, now)) : actionValue(ctl, options, nowOf(box, ctl));
  if (ctl.kind === "knob" && !steps) link.aim(ctl, value);
  try { await set(ctl, value); } catch (e) { if (ctl.kind === "knob") link.aim(ctl, null); throw e; }
  return value;
}

export function actionsOf(ctls) {
  const out = {};
  for (const c of ctls) {
    if (!SENDS.includes(c.kind) || !c.op) continue;
    let options = [];
    if (c.kind === "combo") options = [{ type: "dropdown", id: "value", label: c.label, default: c.def ?? c.choices[0], choices: choiceOpts(c) }];
    else if (c.kind === "toggle") options = [{ type: "dropdown", id: "do", label: "Do", default: "toggle", choices: [{ id: "on", label: "On" }, { id: "off", label: "Off" }, { id: "toggle", label: "Toggle" }] }];
    else if (c.kind === "knob") options = [
      // base 2.x: the shown-when rule is an expression on a field that is never an expression itself (disableAutoExpression)
      { type: "dropdown", id: "do", label: "Do", default: "up", disableAutoExpression: true, choices: [{ id: "set", label: "Set to" }, { id: "up", label: "Up a step" }, { id: "down", label: "Down a step" }] },
      { type: "number", id: "value", label: `Value (${c.min} to ${c.max})`, default: c.min, min: c.min, max: c.max, isVisibleExpression: "$(options:do) == 'set'" },
    ];
    else if (c.kind === "words") options = [{ type: "textinput", id: "value", label: c.label, default: "" }];
    out[id(c)] = { name: `${c.group ? c.group + ": " : ""}${c.label}`, options, ctl: c };
  }
  return out;
}

export function feedbacksOf(ctls) {
  const out = {};
  for (const c of ctls) {
    if (!readable(c)) continue;
    if (c.kind === "combo") out[feedbackId(c)] = { type: "boolean", name: `${c.label} shows`, defaultStyle: { bgcolor: ON_BG, color: WHITE },
      options: [{ type: "dropdown", id: "value", label: "Shows", default: c.def ?? c.choices[0], choices: choiceOpts(c) }], ctl: c };
    else if (["toggle", "led"].includes(c.kind)) out[feedbackId(c)] = { type: "boolean", name: `${c.label} is on`, defaultStyle: { bgcolor: ON_BG, color: WHITE }, options: [], ctl: c };
  }
  return out;
}

// a feedback's answer from the reading
export function feedbackValue(ctl, options, reading) {
  if (ctl.kind === "combo") return reading !== null && reading === options.value;
  return reading === true;
}

export function variablesOf(ctls) {
  return ctls.filter(readable).map((c) => ({ variableId: id(c), name: c.label, ctl: c }));
}

// a reading as a variable shows it
export function variableText(ctl, reading) {
  if (reading === null || reading === undefined) return "";
  if (typeof reading === "boolean") return reading ? "On" : "Off";
  return reading;
}

const btn = (cat, name, text, steps, feedbacks = []) => ({
  type: "button", category: cat, name, style: { text, size: "auto", color: WHITE, bgcolor: BLACK }, steps, feedbacks,
});
const down = (actionId, options = {}) => [{ down: [{ actionId, options }], up: [] }];
const short = (s) => String(s).replace(/\s+Source$/, "").slice(0, 24);

export function presetsOf(ctls, model, label = "kanexpro") {
  const out = {};
  for (const c of ctls) {
    if (!SENDS.includes(c.kind) || !c.op) continue;
    const cat = `${model} ${c.group || "Controls"}`, a = id(c), fb = readable(c) ? feedbackId(c) : null;
    if (c.kind === "combo") {
      if (c.choices.length > 32) continue;
      c.choices.forEach((ch, k) => {
        out[`${a}_${k}`] = btn(cat, `${c.label}: ${ch}`, `${short(c.label)}\n${ch}`, down(a, { value: ch }),
          fb ? [{ feedbackId: fb, options: { value: ch }, style: { bgcolor: ON_BG, color: WHITE } }] : []);
      });
    } else if (c.kind === "toggle") {
      out[a] = btn(cat, c.label, short(c.label), down(a, { do: "toggle" }), fb ? [{ feedbackId: fb, options: {}, style: { bgcolor: ON_BG, color: WHITE } }] : []);
    } else if (c.kind === "knob") {
      out[`${a}_up`] = btn(cat, `${c.label} up`, `${short(c.label)}\nUP\n$(${label}:${a})`, down(a, { do: "up", value: c.min }));
      out[`${a}_down`] = btn(cat, `${c.label} down`, `${short(c.label)}\nDOWN\n$(${label}:${a})`, down(a, { do: "down", value: c.min }));
    } else if (c.kind === "trigger") {
      out[a] = btn(cat, c.label, short(c.label), down(a));
    }
  }
  return out;
}

// presetsOf's buttons for @companion-module/base 2.x: setPresetDefinitions(sections, presets) -- a "simple" preset each
// (same name, style, steps, feedbacks), grouped into one section per category, in presetsOf's order
export function presets2(flat) {
  const sections = [], presets = {};
  for (const [pid, { category, type, ...p }] of Object.entries(flat)) {
    let s = sections.find((x) => x.name === category);
    if (!s) sections.push(s = { id: "s" + sections.length, name: category, definitions: [] });
    s.definitions.push(pid);
    presets[pid] = { type: "simple", ...p };
  }
  return { sections, presets };
}
