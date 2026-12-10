import { DEFAULT_TIERS } from "./tiers.js";
import { clone, isBlank, uniqueId } from "./util.js";

export const SCHEMA_VERSION = 2;
export const RUN_SCHEMA_VERSION = 2;

export const CATEGORY_DEFAULTS = {
  threat: {
    label: "Negate a threat",
    outcomes: {
      failure: { text: "The threat remains active.", effects: [] },
      partial: { text: "The threat is negated at a cost.", effects: [{ type: "resolve" }] },
      success: { text: "The threat is negated.", effects: [{ type: "resolve" }] }
    },
    unresolved: "penalty"
  },
  obstacle: {
    label: "Bypass an obstacle",
    outcomes: {
      failure: { text: "The way stays shut.", effects: [] },
      partial: { text: "You get through, at a cost.", effects: [{ type: "resolve" }] },
      success: { text: "You get through cleanly.", effects: [{ type: "resolve" }] }
    },
    unresolved: "passable-cost-or-hold"
  },
  boon: {
    label: "Find a boon",
    outcomes: {
      failure: { text: "Nothing turns up.", effects: [] },
      partial: { text: "You find something lesser.", effects: [{ type: "resolve" }] },
      success: { text: "You find it.", effects: [{ type: "resolve" }] }
    },
    unresolved: "nothing"
  },
  preparation: {
    label: "Preparation",
    outcomes: {
      failure: { text: "Your preparation yields nothing useful.", effects: [] },
      partial: { text: "You learn a little.", effects: [] },
      success: { text: "You are well prepared.", effects: [] }
    },
    unresolved: "nothing"
  }
};

export const STARTER_STRUCTURES = {
  threats: { name: "Eliminate the Threats", hint: "Required threats with a deadline and a timeout cost." },
  obstacles: { name: "Bypass the Obstacles", hint: "Required gates, alternate approaches, rising danger." },
  find: { name: "Find the Item", hint: "Reach a target number of points across different leads." },
  endure: { name: "Endure the Environment", hint: "Survive a fixed number of rounds of exposure." },
  custom: { name: "Custom structure", hint: "Your own tracks, triggers and endings." }
};

export function blankTemplate(name = "New challenge") {
  return normalizeTemplate({ name });
}

export function defaultDefaults() {
  return {
    tiers: clone(DEFAULT_TIERS),
    dcs: { failure: null, partial: 12, success: 15, exceptional: null },
    natural: { nat1: false, nat20: false },
    dice: {
      benefitCap: null, aidCap: null, baneCap: null,
      eligible: { check: true, save: true, damage: false },
      expiry: "resolution",
      postRollHold: false
    },
    visibility: { dc: "hidden", tierName: "public", effects: "public", approach: "public", label: "public" },
    requireProficiency: false,
    combat: "pause",
    rollVisibility: "public"
  };
}

/** Fill in every field so the rest of the engine never needs to guess. Does not invent IDs for existing ones. */
export function normalizeTemplate(input) {
  const t = clone(input ?? {});
  t.schema = SCHEMA_VERSION;
  t.name = t.name || "Untitled challenge";
  t.id = t.id || uniqueId(t.name, new Set(), "tpl");
  t.description ??= "";
  t.gmNotes ??= "";
  t.structure ??= { preset: "custom" };
  const dd = defaultDefaults();
  t.defaults = { ...dd, ...(t.defaults ?? {}) };
  t.defaults.tiers = DEFAULT_TIERS.map(base => ({ ...base, ...((t.defaults.tiers ?? []).find(x => x.key === base.key) ?? {}) }));
  t.defaults.dcs = { ...dd.dcs, ...(t.defaults.dcs ?? {}) };
  t.defaults.dice = { ...dd.dice, ...(t.defaults.dice ?? {}), eligible: { ...dd.dice.eligible, ...(t.defaults.dice?.eligible ?? {}) } };
  t.defaults.visibility = { ...dd.visibility, ...(t.defaults.visibility ?? {}) };
  t.defaults.natural = { ...dd.natural, ...(t.defaults.natural ?? {}) };
  t.rounds = { count: 3, openEnded: false, ...(t.rounds ?? {}) };
  t.phases = {
    preparation: { enabled: true, text: "" , ...(t.phases?.preparation ?? {}) },
    actions: { text: "", ...(t.phases?.actions ?? {}) },
    consequences: { text: "", ...(t.phases?.consequences ?? {}) },
    resolution: { text: "", ...(t.phases?.resolution ?? {}) },
    roundText: t.phases?.roundText ?? {}
  };
  t.resources = { supply: 0, ...(t.resources ?? {}) };
  t.tracks = (t.tracks ?? []).map(tr => ({ visibility: "public", min: 0, max: null, start: 0, carryTo: null, objective: null, ...tr }));
  t.flags = { ...(t.flags ?? {}) };
  t.states = (t.states ?? []).map(s => ({ visibility: "self", max: 3, levels: [], bane: null, ...s }));
  t.openings = (t.openings ?? []).map(o => ({ targets: "party", count: null, ...o }));
  t.preparations = (t.preparations ?? []).map(a => normalizeAction({ ...a, category: "preparation" }));
  t.actions = (t.actions ?? []).map(a => normalizeAction(a));
  t.consequences = (t.consequences ?? []).map(normalizeConsequence);
  t.triggers = (t.triggers ?? []).map(tr => ({ priority: 50, repeat: "once", limit: null, visibility: "gm", effects: [], ...tr }));
  t.endings = (t.endings ?? []).map(e => ({ priority: 50, kind: "neutral", playerText: "", gmText: "", effects: [], when: null, retreat: false, ...e }));
  t.fallbacks = (t.fallbacks ?? []).map(f => ({ effects: [], cost: null, freshActions: null, ...f }));
  t.texts = (t.texts ?? []).map(x => ({ visibility: "hidden", ...x })); // revealable clues
  return t;
}

export function normalizeAction(a) {
  const out = clone(a);
  out.category ??= "obstacle";
  out.name ||= "Unnamed action";
  out.description ??= "";
  out.gmNotes ??= "";
  out.rounds ??= "all";
  out.deadline ??= null;
  out.required ??= out.category === "obstacle" || out.category === "threat";
  out.passable ??= out.category !== "obstacle";
  out.persistent ??= false;
  out.stages ??= 1;
  out.hidden ??= false;
  out.group ??= null;
  out.when ??= null; // availability criteria (e.g. a flag)
  out.who ??= null; // per-PC availability criteria (e.g. PC Isolated >= 1)
  out.tags ??= [];
  out.lever ??= false; // GM switch: shown in the switch panel, settled narratively
  out.dcs ??= {};
  out.tiers ??= {};
  out.visibility ??= {}; // per-action overrides: dc, tierName, effects
  out.approaches = (out.approaches ?? []).map(ap => ({
    kind: "skill", key: "", abilities: [], dcs: {}, hidden: false, requireProficiency: null, label: null, ...ap
  }));
  const defaults = CATEGORY_DEFAULTS[out.category] ?? CATEGORY_DEFAULTS.obstacle;
  out.outcomes = { ...clone(defaults.outcomes), ...(out.outcomes ?? {}) };
  for (const k of Object.keys(out.outcomes)) {
    out.outcomes[k] = { text: "", effects: [], ...(out.outcomes[k] ?? {}) };
  }
  out.unresolved ??= { effects: [], text: "" };
  return out;
}

export function normalizeConsequence(c) {
  return {
    name: "Consequence",
    playerText: "",
    gmText: "",
    visibility: "public",
    targets: "lead",
    timing: "immediate",
    save: null,
    damage: null,
    conditions: [],
    stacking: "refresh",
    enemies: null,
    buff: null,
    narrative: "",
    challengeReminder: null,
    repeat: "every", // every | once (per challenge) | perRound | deadline
    limit: null,
    priority: 50,
    requireActualLoss: false,
    encounter: null,
    ...c
  };
}

/** Upgrade older stored templates. Each step is pure and logged by the caller. */
export function migrateTemplate(raw) {
  const t = clone(raw);
  const notes = [];
  if (!t.schema || t.schema < 2) {
    // v1 stored approach DCs as "partialDC"/"successDC"
    for (const list of [t.actions ?? [], t.preparations ?? []]) {
      for (const a of list) for (const ap of a.approaches ?? []) {
        if (!isBlank(ap.partialDC) || !isBlank(ap.successDC)) {
          ap.dcs = { ...(ap.dcs ?? {}), partial: ap.partialDC ?? null, success: ap.successDC ?? null };
          delete ap.partialDC; delete ap.successDC;
          notes.push(`Moved approach DCs on "${a.name}" into the dcs field.`);
        }
      }
    }
    t.schema = 2;
  }
  return { template: normalizeTemplate(t), notes };
}

export function allActions(def) {
  return [...(def.preparations ?? []), ...(def.actions ?? [])];
}

export function findAction(def, id) {
  return allActions(def).find(a => a.id === id) ?? null;
}

export function approachLabel(ap, labels = {}) {
  if (ap.label) return ap.label;
  const base = labels[ap.kind]?.[ap.key] ?? ap.key;
  return base;
}
