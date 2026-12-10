/**
 * Template validation. Errors block saving/importing; warnings are design risks shown to the GM.
 * Every message carries a path so the editor and importer can point at the exact field.
 */
import { allActions } from "./schema.js";
import { effectiveBands } from "./tiers.js";
import { references } from "./criteria.js";
import { ABILITIES, CATEGORIES } from "./util.js";

export const EFFECT_TYPES = ["resolve", "stage", "availableLater", "unlock", "lock", "expire", "track", "flag", "resource", "item", "loseItem", "benefit", "bane", "advantage", "reveal", "consequence", "cost", "text", "trigger", "reminder", "state"];
const KINDS = ["skill", "tool", "ability"];
const TIMINGS = ["immediate", "roundClose", "afterChallenge", "encounter"];
const TARGETS = ["lead", "party", "helpers", "encounter"];
const VIS = ["public", "private", "gm"];
const REPEAT = ["once", "perRound", "deadline"];
const CONS_REPEAT = ["every", "once", "perRound", "deadline"];
const STACKING = ["refresh", "extend", "stack", "stronger"];

export function validateTemplate(t, { participants = null, skills = null, tools = null } = {}) {
  const errors = [];
  const warnings = [];
  const err = (path, message) => errors.push({ path, message });
  const warn = (path, message) => warnings.push({ path, message });

  const actions = allActions(t);
  const actionIds = new Set();
  for (const [i, a] of actions.entries()) {
    const path = `${a.category === "preparation" ? "preparations" : "actions"}[${a.name ?? i}]`;
    if (!a.id) err(path, "Missing ID.");
    else if (actionIds.has(a.id)) err(path, `Duplicate ID "${a.id}".`);
    actionIds.add(a.id);
  }
  const trackIds = new Set((t.tracks ?? []).map(x => x.id));
  const consIds = new Set();
  for (const c of t.consequences ?? []) {
    if (consIds.has(c.id)) err(`consequences[${c.name}]`, `Duplicate ID "${c.id}".`);
    consIds.add(c.id);
  }
  const triggerIds = new Set((t.triggers ?? []).map(x => x.id));
  const textIds = new Set((t.texts ?? []).map(x => x.id));
  const endingIds = new Set();
  for (const e of t.endings ?? []) { if (endingIds.has(e.id)) err(`endings[${e.name}]`, `Duplicate ID "${e.id}".`); endingIds.add(e.id); }
  if (new Set((t.tracks ?? []).map(x => x.id)).size !== (t.tracks ?? []).length) err("tracks", "Duplicate track ID.");

  const roundCount = t.rounds?.openEnded ? Infinity : Number(t.rounds?.count ?? 0);
  if (!t.rounds?.openEnded && !(roundCount >= 1)) err("rounds.count", "Round count must be at least 1, or choose open-ended.");

  for (const a of actions) {
    const path = `${a.category === "preparation" ? "preparations" : "actions"}[${a.name}]`;
    if (!CATEGORIES.includes(a.category)) err(`${path}.category`, `Unknown category "${a.category}".`);
    if (!a.approaches?.length && !a.group) err(`${path}.approaches`, "Needs at least one approach.");
    const apIds = new Set();
    for (const ap of a.approaches ?? []) {
      const apath = `${path}.approaches[${ap.key || ap.id}]`;
      if (apIds.has(ap.id)) err(apath, `Duplicate approach ID "${ap.id}".`);
      apIds.add(ap.id);
      if (!KINDS.includes(ap.kind)) err(`${apath}.kind`, `Unknown approach type "${ap.kind}".`);
      if (ap.kind === "skill" && skills && !skills.has(ap.key)) err(`${apath}.key`, `Unknown skill "${ap.key}".`);
      if (ap.kind === "tool" && tools && !tools.has(ap.key)) err(`${apath}.key`, `Unknown tool "${ap.key}".`);
      if (ap.kind === "ability" && !ABILITIES.includes(ap.key)) err(`${apath}.key`, `Unknown ability "${ap.key}".`);
      for (const ab of ap.abilities ?? []) if (!ABILITIES.includes(ab)) err(`${apath}.abilities`, `Unknown ability "${ab}".`);
      const { errors: bandErrors } = effectiveBands(t, a, ap);
      for (const m of bandErrors) err(`${apath}.dcs`, m);
    }
    if (a.deadline != null) {
      if (!Number.isInteger(Number(a.deadline)) || a.deadline < 1) err(`${path}.deadline`, "Deadline must be a round number.");
      else if (a.deadline > roundCount) err(`${path}.deadline`, `Deadline round ${a.deadline} is after the last round (${roundCount}).`);
      const first = Array.isArray(a.rounds) ? Math.min(...a.rounds) : (a.rounds?.from ?? 1);
      if (a.rounds !== "all" && a.deadline < first) err(`${path}.deadline`, "Deadline falls before the action becomes available.");
    }
    if (Array.isArray(a.rounds)) for (const r of a.rounds) if (r > roundCount || r < 1) err(`${path}.rounds`, `Round ${r} is outside the challenge.`);
    if (a.category === "threat" && !(a.stages >= 1)) err(`${path}.stages`, "Stages must be 1 or more.");
    if (a.group) {
      if (a.group.count == null && a.group.percent == null) err(`${path}.group`, "Set a required count or percentage.");
      if (a.group.percent != null && !(a.group.percent > 0 && a.group.percent <= 100)) err(`${path}.group.percent`, "Percentage must be between 1 and 100.");
      if (!a.group.qualify?.length) err(`${path}.group.qualify`, "Choose which tiers qualify.");
      if (participants && a.group.count != null && a.group.count > participants) warn(`${path}.group.count`, `Needs ${a.group.count} qualifying results but only ${participants} PCs are expected; the GM will have to adjudicate.`);
    }
    for (const [tier, o] of Object.entries(a.outcomes ?? {})) checkEffects(o.effects, `${path}.outcomes.${tier}`);
    checkEffects(a.unresolved?.effects, `${path}.unresolved`);
    checkCriteria(a.when, `${path}.when`);
    if (a.category === "obstacle" && !a.passable && a.required && !(t.fallbacks ?? []).length) warn(path, "Impassable obstacle with no authored fallback; the GM will need to settle a blocked round by hand.");
    // all routes hidden with no reveal anywhere
    if (a.required && a.approaches?.length && a.approaches.every(ap => ap.hidden)) {
      const revealed = a.approaches.some(ap => anyReveal(t, `approach:${a.id}:${ap.id}`));
      if (!revealed) warn(path, "Every route depends on a hidden approach and nothing reveals one.");
    }
  }
  for (const c of t.consequences ?? []) {
    const path = `consequences[${c.name}]`;
    const timing = typeof c.timing === "object" ? (c.timing?.round != null ? "round" : "bad") : c.timing;
    if (timing !== "round" && !TIMINGS.includes(timing)) err(`${path}.timing`, `Unknown timing "${JSON.stringify(c.timing)}".`);
    if (typeof c.targets === "string" && !TARGETS.includes(c.targets)) err(`${path}.targets`, `Unknown target "${c.targets}".`);
    if (!VIS.includes(c.visibility)) err(`${path}.visibility`, `Unknown visibility "${c.visibility}".`);
    if (!CONS_REPEAT.includes(c.repeat)) err(`${path}.repeat`, `Unknown repeat "${c.repeat}".`);
    if (!STACKING.includes(c.stacking)) err(`${path}.stacking`, `Unknown stacking "${c.stacking}".`);
    if (c.save && !ABILITIES.includes(c.save.ability)) err(`${path}.save.ability`, `Unknown save ability "${c.save.ability}".`);
    if (c.save && !(Number(c.save.dc) > 0)) err(`${path}.save.dc`, "Save DC must be a positive number.");
    if (c.save && !["none", "half", "full"].includes(c.save.onSuccess ?? "none")) err(`${path}.save.onSuccess`, `Unknown save outcome "${c.save.onSuccess}".`);
    if (c.enemies && !(Number(c.enemies.count) >= 1)) err(`${path}.enemies.count`, "Enemy count must be at least 1.");
    if (c.timing === "encounter" && !c.encounter && !c.enemies?.encounter) warn(path, "Future-encounter consequence has no named encounter; the GM will bind it later.");
  }
  for (const tr of t.triggers ?? []) {
    const path = `triggers[${tr.name ?? tr.id}]`;
    if (!REPEAT.includes(tr.repeat)) err(`${path}.repeat`, `Unknown repeat "${tr.repeat}".`);
    if (tr.repeat === "perRound" && tr.limit == null && !(tr.round && tr.round !== "each")) {
      // allowed only while a condition can turn it off
      if (!tr.when) err(path, "A repeating trigger needs a count limit, a condition or a defined round.");
    }
    if ((tr.effects ?? []).some(e => e.type === "trigger" && e.ref === tr.id) && tr.limit == null) err(path, "This trigger fires itself with no count limit.");
    checkEffects(tr.effects, path);
    checkCriteria(tr.when, `${path}.when`);
  }
  for (const e of t.endings ?? []) {
    checkCriteria(e.when, `endings[${e.name}].when`);
    checkEffects(e.effects, `endings[${e.name}]`);
  }
  for (const f of t.fallbacks ?? []) {
    checkEffects(f.effects, `fallbacks[${f.name}]`);
    if (f.cost?.consequence && !consIds.has(f.cost.consequence)) err(`fallbacks[${f.name}].cost`, `Unknown consequence "${f.cost.consequence}".`);
    for (const id of f.freshActions?.actions ?? []) if (!actionIds.has(id)) err(`fallbacks[${f.name}].freshActions`, `Unknown action "${id}".`);
  }
  for (const c of t.consequences ?? []) {
    if (c.save) { checkEffects(c.save.successEffects, `consequences[${c.name}].save.success`); checkEffects(c.save.failEffects, `consequences[${c.name}].save.fail`); checkEffects(c.save.failBy?.effects, `consequences[${c.name}].save.failBy`); }
  }
  for (const op of t.openings ?? []) if (!consIds.has(op.consequence)) err("openings", `Unknown consequence "${op.consequence}".`);
  for (const tr of t.tracks ?? []) {
    if (tr.carryTo && !trackIds.has(tr.carryTo)) err(`tracks[${tr.name}].carryTo`, `Unknown track "${tr.carryTo}".`);
    if (tr.min != null && tr.max != null && tr.min > tr.max) err(`tracks[${tr.name}]`, "Minimum is above maximum.");
  }
  // design-risk warnings
  if (participants && (t.preparations ?? []).length && t.preparations.length < participants && t.phases?.preparation?.enabled) {
    // each PC may take one preparation; distinct actions are not locked across PCs in preparation only if repeatable
    warn("preparations", `Only ${t.preparations.length} preparation actions for ${participants} PCs.`);
  }
  if (!(t.endings ?? []).some(e => e.when && (JSON.stringify(e.when).includes("finalRoundClosing") || e.when.always)) && !t.rounds?.openEnded) {
    warn("endings", "No ending fires when the final round closes; the GM will be asked to choose.");
  }
  return { ok: errors.length === 0, errors, warnings };

  function checkEffects(list, path) {
    for (const [i, e] of (list ?? []).entries()) {
      const p = `${path}.effects[${i}]`;
      if (!EFFECT_TYPES.includes(e.type)) { err(p, `Unknown effect "${e.type}".`); continue; }
      if (["resolve", "stage", "unlock", "lock", "expire", "availableLater"].includes(e.type) && e.target && !actionIds.has(e.target)) err(p, `Unknown action "${e.target}".`);
      if (["unlock", "lock", "expire"].includes(e.type) && !e.target) err(p, "Needs a target action.");
      if (e.type === "track" && !trackIds.has(e.track)) err(p, `Unknown track "${e.track}".`);
      if (e.type === "track" && e.carryTo && !trackIds.has(e.carryTo)) err(p, `Unknown carry destination "${e.carryTo}".`);
      if (e.type === "consequence" && !consIds.has(e.ref)) err(p, `Unknown consequence "${e.ref}".`);
      if (e.type === "state" && !(t.states ?? []).some(x => x.id === e.state)) err(p, `Unknown condition "${e.state}".`);
      if (e.type === "trigger" && !triggerIds.has(e.ref)) err(p, `Unknown trigger "${e.ref}".`);
      if (e.type === "cost") {
        if (e.consequence && !consIds.has(e.consequence)) err(p, `Unknown consequence "${e.consequence}".`);
        checkEffects(e.then, p);
      }
      if (e.type === "reveal") {
        const [kind, a, b] = String(e.key ?? "").split(":");
        if (["action", "approach", "dc"].includes(kind) && a !== "{action}" && !actionIds.has(a)) err(p, `Reveal refers to unknown action "${a}".`);
        else if (kind === "approach" || kind === "dc") {
          const act = actions.find(x => x.id === a);
          if (act && !act.approaches.some(ap => ap.id === b)) err(p, `Reveal refers to unknown approach "${b}".`);
        }
        if (kind === "text" && !textIds.has(a)) err(p, `Reveal refers to unknown clue "${a}".`);
        if (!["action", "approach", "dc", "text", "occ", "track"].includes(kind)) err(p, `Unknown reveal "${e.key}".`);
      }
      if (["benefit", "bane"].includes(e.type) && !(Number(e.count ?? 1) >= 1)) err(p, "Count must be at least 1.");
    }
  }
  function checkCriteria(c, path) {
    if (!c) return;
    const r = references(c);
    for (const id of r.actions) if (!actionIds.has(id)) err(path, `Unknown action "${id}".`);
    for (const id of r.tracks) if (!trackIds.has(id)) err(path, `Unknown track "${id}".`);
  }
}

function anyReveal(t, key) {
  const scan = list => (list ?? []).some(e => (e.type === "reveal" && e.key === key) || (e.type === "cost" && scan(e.then)));
  return allActions(t).some(a => Object.values(a.outcomes ?? {}).some(o => scan(o.effects))) || (t.triggers ?? []).some(tr => scan(tr.effects));
}
