// KanexPro control module for Bitfocus Companion. One module, every model it carries a profile for
// (profiles.js, the same profile the Home Assistant integration ships for that box). This file only wires
// core.js (what a box sends and reads), link.js (the TCP link) and defs.js (actions, feedbacks, variables, presets)
// into Companion; it is the only file that imports @companion-module/base.
// Setting up a connection only READS the box; nothing is sent to it until a button is pressed.
import { InstanceBase, InstanceStatus } from "@companion-module/base";
import { makeBox } from "./core.js";
import PROFILES from "./profiles.js";   // written by the generator: every model this copy carries
import { makeLink } from "./link.js";
import { actionsOf, feedbacksOf, variablesOf, presetsOf, presets2, sendAction, feedbackValue, variableText } from "./defs.js";
import { brandFeedbacks, brandPresets } from "./look.js";
import { BridgeLink, bridgeAction } from "./bridge.js";

const models = () => Object.keys(PROFILES).sort();

// @companion-module/base 2.x (Companion 5.1+): the module is the default export; no upgrade scripts yet
export const UpgradeScripts = [];

export default class KanexProInstance extends InstanceBase {
  constructor(internal) {
    super(internal);
    this.box = null; this.link = null; this.timer = null; this.polling = false;
  }

  getConfigFields() {
    const ms = models();
    return [
      { type: "static-text", id: "info", width: 12, label: "KanexPro box",
        value: "Pick the model, then the box's IP address. An RS-232 box: the IP address of the KanexPro control expander it is wired to, and that serial port's TCP port. A box driven through its AV-over-IP controller: the controller's IP address and the box's number in its list. A box controlled on its own address (EXT-USB2IP, EXT-AVIP4K-KVM): its own IP address only." },
      { type: "dropdown", id: "model", label: "Model", width: 6, default: ms[0] || "", choices: ms.map((m) => ({ id: m, label: m })) },
      { type: "textinput", id: "host", label: "IP address", width: 6, default: "" },   // any text: a hostname too (base 2.x deprecates Regex.IP)
      { type: "number", id: "port", label: "TCP port (0 = the model's own)", width: 4, min: 0, max: 65535, default: 0 },
      { type: "number", id: "box", label: "Box number in its controller's list (0 = not through a controller)", width: 4, min: 0, max: 999, default: 0 },
      { type: "dropdown", id: "role", label: "Installed as (a transceiver)", width: 4, default: "dec", choices: [{ id: "dec", label: "Decoder" }, { id: "enc", label: "Encoder" }] },
      { type: "number", id: "poll", label: "Read the box every (seconds)", width: 4, min: 2, max: 300, default: 5 },
    ];
  }

  async init(config) { this.config = config; this.start(); }
  async configUpdated(config) { this.stop(); this.config = config; this.start(); }
  async destroy() { this.stop(); }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (this.link) this.link.close();
    this.link = null; this.box = null;
  }

  start() {
    const c = this.config || {};
    let profile;
    profile = PROFILES[c.model];
    if (!profile) { this.updateStatus(InstanceStatus.BadConfig, "Pick a model"); return; }
    if (!c.host) { this.updateStatus(InstanceStatus.BadConfig, "Type the box's IP address"); return; }
    // a box-itself-only box (EXT-USB2IP, EXT-AVIP4K-KVM): its own address, port 80, one request per connection (BoxItself / BoxLink)
    this.box = makeBox(profile, c.box || null, c.role || null, c.host);
    const linkTo = (...a) => (profile.bridge ? new BridgeLink(...a) : makeLink(...a));   // a Dante bridge: its own line (bridge.js)
    this.link = linkTo(this.box, c.host, c.port || profile.wire.port, {
      onStatus: (ok, why) => this.updateStatus(ok ? InstanceStatus.Ok : InstanceStatus.ConnectionFailure, ok ? undefined : why),
      onEvent: () => this.refresh(),
    });
    this.define();
    this.updateStatus(InstanceStatus.Connecting);
    // init must not wait for the box (Companion's connecting guide): the first read runs in the background
    this.pollNow();
    this.timer = setInterval(() => this.pollNow(), Math.max(2, c.poll || 5) * 1000);
  }

  define() {
    const ctls = this.box.ctls();
    const acts = actionsOf(ctls), fbs = brandFeedbacks(feedbacksOf(ctls));
    this.setActionDefinitions(Object.fromEntries(Object.entries(acts).map(([id, a]) => [id, {
      name: a.name, options: a.options,
      callback: async (ev) => {
        try {
          if (this.box.p.bridge) await bridgeAction(this.box, this.link, a.ctl, ev.options);
          else await sendAction(this.box, this.link, a.ctl, ev.options);   // Up / Down: from what the box says, asked first when not known
        } catch (e) {
          this.log("error", `${a.ctl.label}: ${e.message}`);
        }
        this.refresh();
      },
    }])));
    this.setFeedbackDefinitions(Object.fromEntries(Object.entries(fbs).map(([id, f]) => [id, {
      type: f.type, name: f.name, defaultStyle: f.defaultStyle, options: f.options,
      callback: (fb) => feedbackValue(f.ctl, fb.options, this.box ? this.box.reading(f.ctl) : null),
    }])));
    this.vars = variablesOf(ctls);
    this.setVariableDefinitions(Object.fromEntries(this.vars.map((v) => [v.variableId, { name: v.name }])));
    const pr = presets2(brandPresets(presetsOf(ctls, this.box.p.model, this.label), ctls));
    this.setPresetDefinitions(pr.sections, pr.presets);
    this.fbIds = Object.keys(fbs);
  }

  async pollNow() {
    if (this.polling || !this.link) return;
    this.polling = true;
    try { await this.link.pollDue(); } catch (e) { this.log("debug", `read: ${e.message}`); }
    finally { this.polling = false; }
    this.refresh();
  }

  refresh() {
    if (!this.box) return;
    this.setVariableValues(Object.fromEntries(this.vars.map((v) => [v.variableId, variableText(v.ctl, this.box.reading(v.ctl))])));
    if (this.fbIds.length) this.checkFeedbacks(...this.fbIds);
  }
}

