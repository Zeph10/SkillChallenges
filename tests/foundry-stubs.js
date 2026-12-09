/** Minimal Foundry globals for Node tests (not a Foundry environment). */
import { SKILLS, TOOLS, ABILITY_LABELS, SKILL_ABILITY, TOOL_ABILITY } from "../skill-challenges/scripts/core/labels.js";

class AppStub {
  constructor(o = {}) { this.options = o; this.rendered = false; this.element = { querySelector: () => null, querySelectorAll: () => [] }; }
  // getter-only members of the real ApplicationV2: assigning them throws in Foundry
  get form() { return null; }
  get id() { return this.options.id; }
  get title() { return ""; }
  render() { this.rendered = true; return this; }
  close() {}
}
globalThis.foundry = {
  applications: { api: { ApplicationV2: AppStub, DialogV2: { prompt: async () => null, confirm: async () => false } }, handlebars: { renderTemplate: async () => "" } },
  utils: { randomID: (n = 16) => Math.random().toString(36).slice(2, 2 + n) }
};
globalThis.Hooks = { on: () => 1, off() {}, once() {}, callAll() {} };
globalThis.ui = { notifications: { info() {}, warn() {}, error() {} } };
globalThis.canvas = { tokens: { controlled: [] } };
globalThis.fromUuidSync = () => null;
globalThis.fromUuid = async () => null;
globalThis.CONFIG = {
  DND5E: {
    skills: Object.fromEntries(Object.entries(SKILLS).map(([k, l]) => [k, { label: l, ability: SKILL_ABILITY[k] }])),
    tools: Object.fromEntries(Object.entries(TOOLS).map(([k]) => [k, { ability: TOOL_ABILITY[k] }])),
    abilities: Object.fromEntries(Object.entries(ABILITY_LABELS).map(([k, l]) => [k, { label: l }]))
  },
  Dice: { randomUniform: Math.random }, ChatMessage: { modes: { public: {}, gm: {}, blind: {}, self: {} } }, queries: {}
};
globalThis.game = {
  i18n: { localize: k => k, format: (k, d) => `${k} ${JSON.stringify(d)}`, has: () => false },
  user: { id: "gm1", isGM: true },
  users: { activeGM: { id: "gm1" }, filter: () => [], find: () => null, get: () => null },
  settings: { get: () => true, set: async () => {} },
  actors: { filter: () => [], getName: () => null },
  modules: new Map([["skill-challenges", {}]]),
  messages: { contents: [] },
  scenes: [], journal: [], folders: [],
  system: { id: "dnd5e" }
};

