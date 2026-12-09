/**
 * Pure helpers behind the in-Foundry editor (and shared with the spreadsheet importer) so ordinary prep is fast:
 * no manual IDs, inherited defaults, duplicate-row, inline exceptions.
 */
import { allActions, normalizeAction, normalizeTemplate, CATEGORY_DEFAULTS } from "./schema.js";
import { SKILLS, TOOLS, ABILITY_LABELS } from "./labels.js";
import { clone, uniqueId, isBlank } from "./util.js";
import { STARTERS, EXAMPLES } from "./examples/structures.js";
import { WATCHTOWER } from "./examples/watchtower.js";

export function dicePreview(caps, { party = 4, helpers = "matching", benefits = 0, banes = 0 } = {}) {
  const maxHelpers = Math.max(0, party - 1);
  const aidDice = caps.aidCap === null || caps.aidCap === undefined ? maxHelpers : Math.min(Number(caps.aidCap), maxHelpers);
  const per = helpers === "matching" ? 2.5 : 1.5; // ceil(d4/2) averages 1.5
  const benefitDice = caps.benefitCap === null || caps.benefitCap === undefined ? benefits : Math.min(Number(caps.benefitCap), benefits);
  const baneDice = caps.baneCap === null || caps.baneCap === undefined ? banes : Math.min(Number(caps.baneCap), banes);
  const average = aidDice * per + benefitDice * 2.5 - baneDice * 2.5;
  const parts = [];
  if (aidDice) parts.push(`Up to ${aidDice}d4 from Aid${helpers === "matching" ? "" : " (halved)"} (average +${(aidDice * per).toFixed(1).replace(/\.0$/, ".0")})`);
  if (benefitDice) parts.push(`${benefitDice}d4 Benefit`);
  if (baneDice) parts.push(`−${baneDice}d4 Bane`);
  return { aidDice, benefitDice, baneDice, average, text: parts.join(", ").replace("+7.5)", "+7.5)") || "No challenge dice" };
}

export function takenIds(t) {
  return new Set(allActions(t).map(a => a.id));
}

/** Add an action using challenge defaults; only a name and category are needed. */
export function addAction(t, { name = "New action", category = "obstacle", rounds = "all", approaches = [], ...rest } = {}) {
  const id = uniqueId(name, takenIds(t), category === "preparation" ? "prep" : "");
  const a = normalizeAction({ id, name, category, rounds, approaches: [], ...rest });
  for (const ap of approaches) addApproach(a, ap);
  if (category === "preparation") t.preparations.push(a); else t.actions.push(a);
  return a;
}

export function approachDisplay(kind, key) {
  return kind === "skill" ? SKILLS[key] : kind === "tool" ? TOOLS[key] : ABILITY_LABELS[key] ?? key;
}

/** Add an approach; its ID comes from its label, exactly as the spreadsheet importer does. */
export function addApproach(action, { kind = "skill", key, abilities = [], dcs = {}, hidden = false } = {}) {
  const taken = new Set(action.approaches.map(a => a.id));
  const ap = { id: uniqueId(approachDisplay(kind, key), taken), kind, key, abilities: kind === "ability" && !abilities.length ? [key] : abilities, dcs: { ...dcs }, hidden: !!hidden, requireProficiency: null, label: null };
  action.approaches.push(ap);
  return ap;
}

/** Give one action an exceptional outcome (inherits the success effects until edited). */
export function setExceptional(action, dc, text = null) {
  action.tiers = { ...(action.tiers ?? {}), exceptional: { enabled: true } };
  action.dcs = { ...action.dcs, exceptional: Number(dc) };
  const d = CATEGORY_DEFAULTS[action.category].outcomes;
  action.outcomes.exceptional = { text: text ?? d.success.text, effects: clone(d.success.effects) };
  return action;
}

export function ensureApproachIds(action) {
  const taken = new Set();
  for (const ap of action.approaches) {
    if (!ap.id || taken.has(ap.id)) ap.id = uniqueId(approachDisplay(ap.kind, ap.key) || "approach", taken);
    else taken.add(ap.id);
  }
}

export function duplicateAction(t, actionId) {
  const list = t.preparations.some(a => a.id === actionId) ? t.preparations : t.actions;
  const idx = list.findIndex(a => a.id === actionId);
  const copy = clone(list[idx]);
  copy.name = `${copy.name} (copy)`;
  copy.id = uniqueId(copy.name, takenIds(t));
  list.splice(idx + 1, 0, copy);
  return copy;
}

export function removeAction(t, actionId) {
  // report references first; the editor refuses to leave dangling links
  const refs = findReferences(t, actionId);
  return refs;
}

/** Every place that points at an action ID (effects, criteria, fallbacks). */
export function findReferences(t, actionId) {
  const out = [];
  const scanEffects = (list, where) => (list ?? []).forEach((e, i) => {
    if (e.target === actionId) out.push(`${where}.effects[${i}]`);
    if (e.type === "reveal" && String(e.key).split(":")[1] === actionId) out.push(`${where}.effects[${i}]`);
    if (e.type === "cost") scanEffects(e.then, `${where}.effects[${i}].then`);
  });
  const scanCrit = (c, where) => { if (c && JSON.stringify(c).includes(`"action":"${actionId}"`)) out.push(where); };
  for (const a of allActions(t)) {
    for (const [k, o] of Object.entries(a.outcomes ?? {})) scanEffects(o.effects, `${a.name}.outcomes.${k}`);
    scanEffects(a.unresolved?.effects, `${a.name}.unresolved`);
    scanCrit(a.when, `${a.name}.when`);
  }
  for (const e of t.endings ?? []) scanCrit(e.when, `endings.${e.name}`);
  for (const tr of t.triggers ?? []) { scanCrit(tr.when, `triggers.${tr.name ?? tr.id}`); scanEffects(tr.effects, `triggers.${tr.name ?? tr.id}`); }
  for (const f of t.fallbacks ?? []) scanEffects(f.effects, `fallbacks.${f.name}`);
  return out;
}

/** Inline "Add exception": a per-approach override of one tier DC or the ability list. */
export function addException(t, actionId, approachId, { tier, dc, abilities } = {}) {
  const a = allActions(t).find(x => x.id === actionId);
  const ap = a.approaches.find(x => x.id === approachId);
  if (tier) ap.dcs = { ...ap.dcs, [tier]: isBlank(dc) ? null : Number(dc) };
  if (abilities) ap.abilities = abilities;
  return ap;
}

export function newFromStructure(key, name) {
  const src = STARTERS[key] ?? EXAMPLES[key] ?? (key === "watchtower" ? WATCHTOWER : null);
  const t = normalizeTemplate(clone(src ?? { name: name ?? "New challenge" }));
  t.id = uniqueId(name ?? t.name, new Set(), "tpl") + "-" + Math.random().toString(36).slice(2, 6);
  if (name) t.name = name;
  return t;
}

/** Strip everything a playable run needs from editor-only noise; used to compare import routes. */
export function playableDefinition(t) {
  const n = normalizeTemplate(clone(t));
  const strip = a => ({
    id: a.id, name: a.name, category: a.category, rounds: a.rounds, deadline: a.deadline, required: a.required, passable: a.passable, hidden: a.hidden,
    approaches: a.approaches.map(ap => ({ id: ap.id, kind: ap.kind, key: ap.key, abilities: [...(ap.abilities ?? [])].sort(), dcs: Object.fromEntries(Object.entries(ap.dcs ?? {}).filter(([, v]) => !isBlank(v))), hidden: !!ap.hidden })),
    dcs: Object.fromEntries(Object.entries(a.dcs ?? {}).filter(([, v]) => !isBlank(v))),
    outcomes: Object.fromEntries(Object.entries(a.outcomes).map(([k, o]) => [k, { text: o.text ?? "", effects: o.effects ?? [] }])),
    tiers: a.tiers ?? {}
  });
  return {
    name: n.name,
    rounds: n.rounds,
    defaults: { dcs: n.defaults.dcs, tiers: n.defaults.tiers.map(x => ({ key: x.key, label: x.label, enabled: x.enabled })) },
    preparations: n.preparations.map(strip),
    actions: n.actions.map(strip)
  };
}

/**
 * The editor edits workbook rows; fields the rows cannot express (enemy actor links, buffs, per-action dice caps,
 * visibility overrides, approach labels...) are carried over from the template being edited, matched by ID.
 */
export function carryAdvanced(base, next) {
  if (!base) return next;
  const out = clone(next);
  const byId = list => new Map((list ?? []).map(x => [x.id, x]));
  const baseActions = byId(allActions(base));
  for (const a of allActions(out)) {
    const b = baseActions.get(a.id);
    if (!b) continue;
    for (const k of ["visibility", "dice"]) if (b[k] && Object.keys(b[k]).length) a[k] = { ...clone(b[k]), ...(a[k] ?? {}) };
    for (const k of ["startsLocked", "repeatable", "requireProficiency"]) if (b[k] !== undefined && a[k] === undefined) a[k] = clone(b[k]);
    if (b.tiers) for (const [tk, tv] of Object.entries(b.tiers)) if (tk !== "exceptional" && !a.tiers?.[tk]) a.tiers = { ...(a.tiers ?? {}), [tk]: clone(tv) };
    if (!a.rollVisibility && b.rollVisibility) a.rollVisibility = b.rollVisibility;
    const bAps = byId(b.approaches);
    for (const ap of a.approaches) {
      const bp = bAps.get(ap.id);
      if (!bp) continue;
      for (const k of ["label", "dcVisibility"]) if (bp[k] != null && ap[k] == null) ap[k] = clone(bp[k]);
      if (ap.requireProficiency == null && bp.requireProficiency != null) ap.requireProficiency = bp.requireProficiency;
    }
  }
  const bc = byId(base.consequences);
  for (const c of out.consequences) {
    const b = bc.get(c.id);
    if (!b) continue;
    if (b.buff && !c.buff) c.buff = clone(b.buff);
    if (b.enemies && c.enemies) {
      c.enemies.actorUuid ??= b.enemies.actorUuid ?? null;
      if (b.enemies.buff && !c.enemies.buff) c.enemies.buff = clone(b.enemies.buff);
      if (b.enemies.filter && !c.enemies.filter) c.enemies.filter = b.enemies.filter;
    }
    if (b.stacking && c.stacking === "refresh") c.stacking = b.stacking;
    if (b.limit != null && c.limit == null) c.limit = b.limit;
    if (Array.isArray(b.targets) && c.targets === "party") c.targets = clone(b.targets);
  }
  out.defaults.natural = clone(base.defaults?.natural ?? out.defaults.natural);
  out.defaults.dice.eligible = clone(base.defaults?.dice?.eligible ?? out.defaults.dice.eligible);
  for (const k of ["effects", "approach", "label"]) if (base.defaults?.visibility?.[k]) out.defaults.visibility[k] = base.defaults.visibility[k];
  if (base.hiddenResources) out.hiddenResources = clone(base.hiddenResources);
  out.phases.actions = clone(base.phases?.actions ?? out.phases.actions);
  return normalizeTemplate(out);
}

/** Replace an action's old display name inside phrase cells when the GM renames it in the editor. */
export function renameInRows(rows, oldName, newName) {
  if (!oldName || oldName === newName) return rows;
  const esc = oldName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`(^|[\\s;,>=/])${esc}(?=$|[\\s;,/])`, "g");
  const phraseCols = { Effects: ["Effects", "Action"], Triggers: ["When", "Effects"], Endings: ["When"], "Ending Extras": ["When"], Fallbacks: ["Effects"], Actions: ["Available when"], "Approach Details": ["Action"] };
  for (const [sheet, cols] of Object.entries(phraseCols)) {
    for (const r of rows[sheet] ?? []) for (const c of cols) {
      if (typeof r[c] !== "string") continue;
      if (c === "Action") { if (r[c] === oldName) r[c] = newName; }
      else r[c] = r[c].replace(re, (m, pre) => `${pre}${newName}`);
    }
  }
  return rows;
}
