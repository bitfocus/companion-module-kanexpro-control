// The module's buttons in KanexPro's own colours, the same panel as KanexPro's Stream Deck plugin draws:
//   idle  very dark navy #00141C, white words          lit  brand navy #003C53, brand orange #EB6313 words
//   muted (a mute that is on)  a restrained red #C8372D, white words
// No bright fill: in a dark room a solid bright key reads as a white block. Companion draws a button from text and
// colours only, so "this is on now" is the orange words on the brand navy. Only main.js imports this file.
import { feedbackId } from "./defs.js";

export const LOOK = { face: 0x00141c, lit: 0x003c53, text: 0xffffff, orange: 0xeb6313, red: 0xc8372d };
export const hex = (n) => "#" + n.toString(16).padStart(6, "0");

const isMute = (c) => !!c && c.kind === "toggle" && /mute/i.test(`${c.op || ""} ${c.name || ""}`) && !/av ?mute|picture/i.test(`${c.op || ""} ${c.label || ""}`);
export const idleStyle = () => ({ color: LOOK.text, bgcolor: LOOK.face });
export const litStyle = (ctl) => (isMute(ctl) ? { bgcolor: LOOK.red, color: LOOK.text } : { bgcolor: LOOK.lit, color: LOOK.orange });

// feedbacksOf's definitions with the lit style as each one's default
export function brandFeedbacks(fbs) {
  return Object.fromEntries(Object.entries(fbs).map(([id, f]) => [id, { ...f, defaultStyle: litStyle(f.ctl) }]));
}
// presetsOf's buttons: the idle face, and each feedback's own lit style (ctls: the box's controls, to tell a mute)
export function brandPresets(flat, ctls = []) {
  const by = new Map(ctls.map((c) => [feedbackId(c), c]));
  return Object.fromEntries(Object.entries(flat).map(([id, p]) => [id, {
    ...p, style: { ...p.style, ...idleStyle() },
    feedbacks: (p.feedbacks || []).map((f) => ({ ...f, style: litStyle(by.get(f.feedbackId)) })),
  }]));
}
