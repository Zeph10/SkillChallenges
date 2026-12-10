/**
 * Spreadsheet authoring. Works on plain rows ({ header: value } objects per sheet) so it is independent of the
 * xlsx parser: the Foundry layer reads .xlsx with the bundled SheetJS build, the build tool writes .xlsx with
 * dropdowns, and tests run both directions in Node.
 *
 * Cells are data, never code: phrases are parsed by a fixed grammar, nothing is evaluated.
 */
import { CATEGORY_DEFAULTS, normalizeTemplate, allActions } from "./schema.js";
import { validateTemplate } from "./validate.js";
import { SKILLS, TOOLS, ABILITY_LABELS, ABILITY_SHORT } from "./labels.js";
import { clone, isBlank, slugify, uniqueId } from "./util.js";

export const SHEETS = {
  challenge: "Challenge",
  actions: "Actions",
  approaches: "Approach Details",
  effects: "Effects",
  consequences: "Consequences",
  tracks: "Tracks",
  triggers: "Triggers",
  endings: "Endings",
  extras: "Ending Extras",
  fallbacks: "Fallbacks",
  clues: "Clues"
};

export const APPROACH_SLOTS = 4;

export const ACTION_COLUMNS = [
  "ID", "Name", "Type", "Rounds", "Deadline", "Required", "Passable", "Hidden", "Persistent", "Stages", "Available when",
  "Description", "Partial DC", "Success DC", "Exceptional DC", "Failure DC",
  ...Array.from({ length: APPROACH_SLOTS }, (_, i) => [`Approach ${i + 1}`, `Abilities ${i + 1}`, `Partial DC ${i + 1}`, `Success DC ${i + 1}`, `Hidden ${i + 1}`]).flat(),
  "Failure", "Partial", "Success", "Exceptional", "Unresolved", "Group", "Group qualifies", "Roll visibility", "GM notes"
];
export const APPROACH_DETAIL_COLUMNS = ["Action", "Approach", "ID", "Abilities", "Failure DC", "Partial DC", "Success DC", "Exceptional DC", "Hidden", "Requires proficiency"];
export const EFFECT_COLUMNS = ["Action", "Tier", "Effects", "Visibility"];
export const CONSEQUENCE_COLUMNS = ["ID", "Name", "Targets", "Timing", "Save", "Save DC", "On save", "Damage", "Damage type", "Shared roll", "Conditions", "Enemy", "Enemy count", "Encounter", "Visibility", "Repeat", "Requires actual loss", "Player text", "GM text"];
export const TRACK_COLUMNS = ["ID", "Name", "Start", "Min", "Max", "Visible", "Carry to"];
export const TRIGGER_COLUMNS = ["ID", "Name", "Round", "Repeat", "Limit", "When", "Effects", "Priority", "Visibility"];
export const ENDING_COLUMNS = ["ID", "Name", "Kind", "Priority", "When", "Retreat", "Player text", "GM text"];
export const EXTRA_COLUMNS = ["Ending", "When", "Player text", "Visibility"];
export const FALLBACK_COLUMNS = ["ID", "Name", "Cost", "Cost label", "Effects", "GM text"];
export const CLUE_COLUMNS = ["ID", "Title", "Text", "Visibility"];
export const CHALLENGE_FIELDS = [
  "ID", "Name", "Description", "GM notes", "Rounds", "Tiers", "Failure DC", "Partial DC", "Success DC", "Exceptional DC",
  "Catastrophe label", "Failure label", "Partial label", "Success label", "Exceptional label",
  "DC visibility", "Tier names visible", "Roll visibility", "Benefit cap", "Aid cap", "Bane cap", "Post-roll hold",
  "Requires proficiency", "Preparation", "Preparation text", "Round text 1", "Round text 2", "Round text 3", "Round text 4", "Round text 5",
  "Consequences text", "Resolution text", "Starting supply", "Starting flags", "Structure", "Combat"
];

export const ENUMS = {
  Type: ["Preparation", "Threat", "Obstacle", "Boon"],
  YesNo: ["Yes", "No"],
  Tier: ["Catastrophe", "Failure", "Partial", "Success", "Exceptional", "Unresolved"],
  Targets: ["Lead", "Party", "Helpers", "Encounter"],
  Timing: ["Immediate", "Round close", "After challenge", "Future encounter", "Round 1", "Round 2", "Round 3", "Round 4", "Round 5"],
  OnSave: ["No effect", "Half", "Full"],
  Visibility: ["Public", "Private", "GM only"],
  DCVisibility: ["Hidden", "Public"],
  RollVisibility: ["Public", "Private", "Blind"],
  Repeat: ["Once", "Each round", "At deadline"],
  ConsRepeat: ["Every time", "Once", "Each round", "At deadline"],
  Kind: ["Victory", "Failure", "Neutral", "Retreat"],
  Tiers: ["3", "5"],
  Ability: ["Strength", "Dexterity", "Constitution", "Intelligence", "Wisdom", "Charisma"],
  Combat: ["Pause", "Alongside"]
};

/* ------------------------------------------------------------------ */
/*  Small parsers                                                      */
/* ------------------------------------------------------------------ */

const str = v => (v === undefined || v === null ? "" : String(v).trim());
const yes = v => /^(y|yes|true|1|x)$/i.test(str(v));
const no = v => /^(n|no|false|0)$/i.test(str(v));
const num = v => (str(v) === "" ? null : Number(str(v)));

function approachLookup(labels) {
  const map = new Map();
  const add = (label, value) => map.set(label.toLowerCase().replace(/[’']/g, "'"), value);
  for (const [k, l] of Object.entries(SKILLS)) { add(l, { kind: "skill", key: k, label: l }); add(k, { kind: "skill", key: k, label: l }); }
  for (const [k, l] of Object.entries(TOOLS)) { add(l, { kind: "tool", key: k, label: l }); add(`tool:${k}`, { kind: "tool", key: k, label: l }); }
  for (const [k, l] of Object.entries(ABILITY_LABELS)) { add(l, { kind: "ability", key: k, label: l }); add(ABILITY_SHORT[k], { kind: "ability", key: k, label: l }); }
  for (const [k, l] of Object.entries(labels?.skills ?? {})) add(l, { kind: "skill", key: k, label: SKILLS[k] ?? l });
  for (const [k, l] of Object.entries(labels?.tools ?? {})) add(l, { kind: "tool", key: k, label: TOOLS[k] ?? l });
  return text => map.get(str(text).toLowerCase().replace(/[’']/g, "'")) ?? null;
}

function parseAbilities(text) {
  const t = str(text);
  if (!t) return { abilities: [], bad: [] };
  const out = [], bad = [];
  for (const part of t.split(/[\/,;+ ]+/).filter(Boolean)) {
    const k = Object.entries(ABILITY_SHORT).find(([, s]) => s.toLowerCase() === part.toLowerCase())?.[0]
      ?? Object.entries(ABILITY_LABELS).find(([, s]) => s.toLowerCase() === part.toLowerCase())?.[0];
    if (k) out.push(k); else bad.push(part);
  }
  return { abilities: out, bad };
}

function parseRounds(text) {
  const t = str(text).toLowerCase();
  if (!t || t === "all" || t === "any") return { value: "all" };
  const m = t.match(/^(\d+)\s*-\s*(\d+)$/);
  if (m) return { value: { from: Number(m[1]), to: Number(m[2]) } };
  const parts = t.split(/[,; ]+/).filter(Boolean);
  if (parts.every(p => /^\d+$/.test(p))) return { value: parts.map(Number) };
  return { error: `Rounds must be "all", a number, a list like "1,3" or a range like "1-2" (got "${text}").` };
}

function formatRounds(r) {
  if (r === "all" || r == null) return "all";
  if (Array.isArray(r)) return r.join(",");
  return `${r.from}-${r.to}`;
}

const TIER_KEYS = { catastrophe: "catastrophe", "catastrophic failure": "catastrophe", failure: "failure", partial: "partial", "partial success": "partial", success: "success", exceptional: "exceptional", "exceptional success": "exceptional", unresolved: "unresolved" };
const VIS = { public: "public", private: "private", "gm only": "gm", gm: "gm", hidden: "gm" };

/* ------------------------------------------------------------------ */
/*  Reference resolution by human-readable selectors                   */
/* ------------------------------------------------------------------ */

class Refs {
  constructor() { this.tables = {}; }
  register(kind, id, name) {
    const t = (this.tables[kind] ??= { byId: new Map(), byName: new Map() });
    t.byId.set(id, id);
    const key = str(name).toLowerCase();
    if (key && !(t.byName.get(key) ?? []).includes(id)) t.byName.set(key, [...(t.byName.get(key) ?? []), id]);
  }
  resolve(kind, text) {
    const t = this.tables[kind];
    const s = str(text);
    if (!t) return { error: `Unknown ${kind} "${s}".` };
    if (t.byId.has(s)) return { id: s };
    const hits = t.byName.get(s.toLowerCase()) ?? [];
    if (hits.length === 1) return { id: hits[0] };
    if (hits.length > 1) return { error: `"${s}" matches more than one ${kind}; use its ID (${hits.join(", ")}).` };
    return { error: `Unknown ${kind} "${s}".` };
  }
}

/* ------------------------------------------------------------------ */
/*  Effect phrases                                                     */
/* ------------------------------------------------------------------ */

function splitTop(text, sep = ";") {
  return str(text).split(sep).map(s => s.trim()).filter(Boolean);
}

/**
 * Parse an effect phrase list. Grammar (case-insensitive):
 *   Resolve [<action>] | Stage [<action>] | Expire [<action>] | Unlock <action> | Lock <action> | Available later
 *   Flag <key> [= <value>] | Track <track> +N | Track <track> -N | Track <track> = N [carry to <track>]
 *   Resource <key> +N | Item <name> [to self] | Lose item <name>
 *   Benefit N [to self|party|helpers|beneficiary] [carry forward] [on <action>]
 *   Bane N [personal|gm] | Advantage [to self|party] [on <action>]
 *   Reveal DC <action> / <approach> / <tier> [to self|party] | Reveal approach <action> / <approach> [to ...]
 *   Reveal action <action> [to ...] | Reveal clue <title> [to ...]
 *   Consequence <name> | Trigger <name> | Text <words> | Reminder <challenge>: <adjustment>
 *   Cost <consequence> | Cost resource <key> -N | Cost lose item <name>  [offer] [party] [actual loss] => <then, comma separated>
 */
export function parseEffects(text, refs, ctx = {}) {
  const effects = [];
  const errors = [];
  for (const phrase of splitTop(text)) {
    try { effects.push(parsePhrase(phrase, refs, ctx)); } catch (e) { errors.push(e.message); }
  }
  return { effects, errors };
}

function need(r) {
  if (r.error) throw new Error(r.error);
  return r.id;
}

function toPart(rest) {
  const m = rest.match(/\s+to\s+(self|party|helpers|beneficiary|lead)\s*$/i);
  return m ? { rest: rest.slice(0, m.index).trim(), to: m[1].toLowerCase() } : { rest, to: null };
}

function parsePhrase(p, refs, ctx) {
  let m;
  // optional guard on the acting PC: "<effect> if PC Bearer >= 1"
  const guard = p.match(/^(.+?)\s+if\s+((?:PC|Any PC|No PC|Flag|Not flag|Track|Round|Final round)\b.*)$/i);
  if (guard && !/^cost\s/i.test(p)) { const eff = parsePhrase(guard[1].trim(), refs, ctx); eff.when = parseCriteria(guard[2], refs); return eff; }
  if ((m = p.match(/^condition\s+(.+?)\s*(=|\+|-)\s*(\d+)(?:\s+to\s+(self|party|lead|helpers|group))?$/i))) {
    const eff = { type: "state", state: need(refs.resolve("state", m[1])), to: (m[4] ?? "self").toLowerCase() };
    if (m[2] === "=") eff.set = Number(m[3]); else eff.delta = (m[2] === "-" ? -1 : 1) * Number(m[3]);
    return eff;
  }
  const lc = p.toLowerCase();
  if ((m = p.match(/^cost\s+(.+?)(?:\s*=>\s*(.+))?$/i))) {
    let spec = m[1].trim();
    const thenText = m[2] ?? "";
    const flags = {};
    for (const f of ["offer", "party", "actual loss"]) {
      const re = new RegExp(`\\s+${f}\\s*$`, "i");
      while (re.test(spec)) { flags[f] = true; spec = spec.replace(re, "").trim(); }
      const re2 = new RegExp(`\\s+${f}(\\s+)`, "i");
      if (re2.test(spec)) { flags[f] = true; spec = spec.replace(re2, "$1").trim(); }
    }
    const eff = { type: "cost", mandatory: !flags.offer, who: flags.party ? "party" : "lead" };
    let mm;
    if ((mm = spec.match(/^resource\s+(\S+)\s+([+-]\d+)$/i))) { eff.resource = { key: mm[1], delta: Number(mm[2]) }; eff.label = `${mm[1]} ${mm[2]}`; }
    else if ((mm = spec.match(/^lose item\s+(.+)$/i))) { eff.loseItem = mm[1]; eff.label = `Lose ${mm[1]}`; }
    else { eff.consequence = need(refs.resolve("consequence", spec)); eff.label = ctx.consequenceName?.(eff.consequence) ?? spec; }
    if (flags["actual loss"]) eff.requireActualLoss = true;
    eff.then = thenText ? splitTop(thenText, ",").map(x => parsePhrase(x, refs, ctx)) : [];
    return eff;
  }
  if ((m = p.match(/^(resolve|stage|expire)(?:\s+(.+))?$/i))) {
    const type = m[1].toLowerCase();
    if (!m[2]) {
      if (type === "expire") return { type, target: need(refs.resolve("action", ctx.selfId)) };
      return { type };
    }
    return { type, target: need(refs.resolve("action", m[2])) };
  }
  if ((m = p.match(/^(unlock|lock)\s+(.+)$/i))) return { type: m[1].toLowerCase(), target: need(refs.resolve("action", m[2])) };
  if (/^available later$/i.test(p)) return { type: "availableLater" };
  if ((m = p.match(/^flag\s+([^=]+?)(?:\s*=\s*(.+))?$/i))) {
    const v = m[2] === undefined ? undefined : /^true$/i.test(m[2]) ? true : /^false$/i.test(m[2]) ? false : (Number.isFinite(Number(m[2])) ? Number(m[2]) : m[2]);
    return v === undefined ? { type: "flag", key: m[1].trim() } : { type: "flag", key: m[1].trim(), value: v };
  }
  if ((m = p.match(/^track\s+(.+?)\s*(=|\+|-)\s*(\d+)(?:\s+carry to\s+(.+))?$/i))) {
    const eff = { type: "track", track: need(refs.resolve("track", m[1])) };
    if (m[2] === "=") eff.set = Number(m[3]); else eff.delta = (m[2] === "-" ? -1 : 1) * Number(m[3]);
    if (m[4]) eff.carryTo = need(refs.resolve("track", m[4]));
    return eff;
  }
  if ((m = p.match(/^resource\s+(\S+)\s+([+-]\d+)$/i))) return { type: "resource", key: m[1], delta: Number(m[2]) };
  if ((m = p.match(/^lose item\s+(.+)$/i))) return { type: "loseItem", name: m[1].trim() };
  if ((m = p.match(/^item\s+(.+)$/i))) {
    const { rest, to } = toPart(m[1]);
    return { type: "item", name: rest, to: to ?? "party" };
  }
  if ((m = p.match(/^(benefit|advantage)(?:\s+(\d+))?(.*)$/i))) {
    const type = m[1].toLowerCase();
    let rest = m[3] ?? "";
    const eff = { type };
    if (type === "benefit") eff.count = Number(m[2] ?? 1);
    const on = rest.match(/\s+on\s+(.+)$/i);
    if (on) { eff.scope = { actionId: need(refs.resolve("action", on[1])) }; rest = rest.slice(0, on.index); }
    if (/carry forward/i.test(rest)) { eff.carryForward = true; rest = rest.replace(/carry forward/i, ""); }
    if (/for saves/i.test(rest)) { eff.eligible = { check: false, save: true }; rest = rest.replace(/for saves/i, ""); }
    const named = rest.match(/\s+named\s+"([^"]+)"/i);
    if (named) { eff.name = named[1]; rest = rest.replace(named[0], ""); }
    const to = rest.match(/to\s+(self|party|helpers|beneficiary|lead)/i);
    eff.to = to ? to[1].toLowerCase() : "self";
    return eff;
  }
  if ((m = p.match(/^bane(?:\s+(\d+))?(?:\s+(personal|gm))?$/i))) return { type: "bane", count: Number(m[1] ?? 1), to: (m[2] ?? "gm").toLowerCase() === "personal" ? "personal" : "gm" };
  if ((m = p.match(/^reveal\s+(dc|approach|action|clue)\s+(.+)$/i))) {
    const kind = m[1].toLowerCase();
    const { rest, to } = toPart(m[2]);
    let key;
    if (kind === "dc") {
      const [a, ap, tier] = rest.split("/").map(x => x.trim());
      const aid = need(refs.resolve("action", a));
      const apid = need(refs.resolve(`approach:${aid}`, ap));
      const tk = TIER_KEYS[str(tier).toLowerCase()];
      if (!tk || tk === "unresolved") throw new Error(`Unknown tier "${tier}".`);
      key = `dc:${aid}:${apid}:${tk}`;
    } else if (kind === "approach") {
      const [a, ap] = rest.split("/").map(x => x.trim());
      const aid = need(refs.resolve("action", a));
      key = `approach:${aid}:${need(refs.resolve(`approach:${aid}`, ap))}`;
    } else if (kind === "action") key = `action:${need(refs.resolve("action", rest))}`;
    else key = `text:${need(refs.resolve("clue", rest))}`;
    return { type: "reveal", key, to: to ?? "self" };
  }
  if ((m = p.match(/^consequence\s+(.+)$/i))) return { type: "consequence", ref: need(refs.resolve("consequence", m[1])) };
  if ((m = p.match(/^trigger\s+(.+)$/i))) return { type: "trigger", ref: need(refs.resolve("trigger", m[1])) };
  if ((m = p.match(/^text\s*:?\s+(.+)$/i))) return { type: "text", text: m[1] };
  if ((m = p.match(/^reminder\s+(.+?):\s*(.+)$/i))) return { type: "reminder", challenge: m[1].trim(), adjustment: m[2].trim() };
  throw new Error(`Cannot read effect "${p}".`);
}

/** Inverse of parseEffects, used for workbook export. */
export function formatEffects(effects, names) {
  return (effects ?? []).map(e => formatEffect(e, names)).join("; ");
}

function formatEffect(e, n) {
  const A = id => n.action(id), T = id => n.track(id);
  switch (e.type) {
    case "resolve": case "stage": return e.target ? `${cap(e.type)} ${A(e.target)}` : cap(e.type);
    case "expire": return e.target ? `Expire ${A(e.target)}` : "Expire";
    case "unlock": case "lock": return `${cap(e.type)} ${A(e.target)}`;
    case "availableLater": return "Available later";
    case "flag": return e.value === undefined ? `Flag ${e.key}` : `Flag ${e.key} = ${e.value}`;
    case "track": return `Track ${T(e.track)} ${e.set != null ? `= ${e.set}` : (e.delta < 0 ? `-${-e.delta}` : `+${e.delta}`)}${e.carryTo ? ` carry to ${T(e.carryTo)}` : ""}`;
    case "resource": return `Resource ${e.key} ${e.delta < 0 ? e.delta : `+${e.delta}`}`;
    case "item": return `Item ${e.name}${e.to && e.to !== "party" ? ` to ${e.to}` : ""}`;
    case "loseItem": return `Lose item ${e.name}`;
    case "benefit": return `Benefit ${e.count ?? 1} to ${e.to ?? "self"}${e.carryForward ? " carry forward" : ""}${e.scope?.actionId ? ` on ${A(e.scope.actionId)}` : ""}`;
    case "advantage": return `Advantage to ${e.to ?? "self"}${e.scope?.actionId ? ` on ${A(e.scope.actionId)}` : ""}`;
    case "bane": return `Bane ${e.count ?? 1} ${e.to === "personal" ? "personal" : "gm"}`;
    case "reveal": {
      const [kind, a, b, c] = e.key.split(":");
      const to = ` to ${e.to ?? "self"}`;
      if (kind === "dc") return `Reveal DC ${A(a)} / ${n.approach(a, b)} / ${cap(c)}${to}`;
      if (kind === "approach") return `Reveal approach ${A(a)} / ${n.approach(a, b)}${to}`;
      if (kind === "action") return `Reveal action ${A(a)}${to}`;
      return `Reveal clue ${n.clue(a)}${to}`;
    }
    case "consequence": return `Consequence ${n.consequence(e.ref)}`;
    case "state": return `Condition ${n.state?.(e.state) ?? e.state} ${e.set != null ? `= ${e.set}` : (e.delta < 0 ? `-${-e.delta}` : `+${e.delta}`)}${e.to && e.to !== "self" ? ` to ${e.to}` : ""}`;
    case "trigger": return `Trigger ${n.trigger(e.ref)}`;
    case "text": return `Text: ${e.text}`;
    case "reminder": return `Reminder ${e.challenge}: ${e.adjustment}`;
    case "cost": {
      let s = "Cost ";
      if (e.resource) s += `resource ${e.resource.key} ${e.resource.delta}`;
      else if (e.loseItem) s += `lose item ${e.loseItem}`;
      else s += n.consequence(e.consequence);
      if (!e.mandatory) s += " offer";
      if (e.who === "party") s += " party";
      if (e.requireActualLoss) s += " actual loss";
      if (e.then?.length) s += ` => ${e.then.map(x => formatEffect(x, n)).join(", ")}`;
      return s;
    }
    default: return `Text: ${JSON.stringify(e)}`;
  }
}

const cap = s => s.charAt(0).toUpperCase() + s.slice(1);

/* ------------------------------------------------------------------ */
/*  Criteria phrases                                                   */
/* ------------------------------------------------------------------ */

export function parseCriteria(text, refs) {
  const t = str(text);
  if (!t) return null;
  const hasAnd = /\s+AND\s+/i.test(t), hasOr = /\s+OR\s+/i.test(t);
  if (hasAnd && hasOr) throw new Error(`Mixing AND and OR in "${t}" is ambiguous; split it into separate rows or use one.`);
  if (hasAnd) return { all: t.split(/\s+AND\s+/i).map(x => atom(x, refs)) };
  if (hasOr) return { any: t.split(/\s+OR\s+/i).map(x => atom(x, refs)) };
  return atom(t, refs);
}

function atom(s, refs) {
  let m;
  s = s.trim();
  if (/^always$/i.test(s)) return { always: true };
  if (/^final round$/i.test(s)) return { finalRoundClosing: true };
  if (/^all required resolved$/i.test(s)) return { allRequiredResolved: true };
  if ((m = s.match(/^round\s*(>=)?\s*(\d+)$/i))) return m[1] ? { roundAtLeast: Number(m[2]) } : { round: Number(m[2]) };
  if ((m = s.match(/^not flag\s+(.+)$/i))) return { flag: m[1].trim(), eq: false };
  if ((m = s.match(/^flag\s+([^=]+?)(?:\s*=\s*(.+))?$/i))) return m[2] === undefined ? { flag: m[1].trim() } : { flag: m[1].trim(), eq: /^true$/i.test(m[2]) ? true : /^false$/i.test(m[2]) ? false : m[2] };
  if ((m = s.match(/^track\s+(.+?)\s*(>=|<=|==|=|>|<|!=)\s*(-?\d+)$/i))) return { track: need(refs.resolve("track", m[1])), op: m[2] === "=" ? "==" : m[2], value: Number(m[3]) };
  if ((m = s.match(/^resource\s+(\S+)\s*(>=|<=|==|=|>|<)\s*(-?\d+)$/i))) return { resource: m[1], op: m[2] === "=" ? "==" : m[2], value: Number(m[3]) };
  if ((m = s.match(/^(any pc|no pc|pc)\s+(.+?)\s*(>=|<=|==|=|>|<|!=)\s*(-?\d+)$/i))) {
    const id = need(refs.resolve("state", m[2]));
    const op = m[3] === "=" ? "==" : m[3], value = Number(m[4]);
    const who = m[1].toLowerCase();
    if (who === "pc") return { selfState: id, op, value };
    if (who === "any pc") return { anyState: id, op, value };
    return { not: { anyState: id, op, value } };
  }
  if ((m = s.match(/^item\s+(.+)$/i))) return { item: m[1].trim() };
  if ((m = s.match(/^action\s+(.+?)\s+(resolved|unresolved|attempted|unattempted)$/i))) return { action: need(refs.resolve("action", m[1])), is: m[2].toLowerCase() };
  throw new Error(`Cannot read condition "${s}".`);
}

export function formatCriteria(c, n) {
  if (!c) return "";
  if (c.all) return c.all.map(x => formatCriteria(x, n)).join(" AND ");
  if (c.any) return c.any.map(x => formatCriteria(x, n)).join(" OR ");
  if (c.always) return "Always";
  if (c.finalRoundClosing) return "Final round";
  if (c.allRequiredResolved) return "All required resolved";
  if (c.round != null) return `Round ${c.round}`;
  if (c.roundAtLeast != null) return `Round >= ${c.roundAtLeast}`;
  if (c.flag) return c.eq === false ? `Not flag ${c.flag}` : c.eq === undefined || c.eq === true ? `Flag ${c.flag}` : `Flag ${c.flag} = ${c.eq}`;
  if (c.track) return `Track ${n.track(c.track)} ${c.op ?? ">="} ${c.value}`;
  if (c.resource) return `Resource ${c.resource} ${c.op ?? ">="} ${c.value ?? 1}`;
  if (c.item) return `Item ${c.item}`;
  if (c.action) return `Action ${n.action(c.action)} ${c.is ?? "resolved"}`;
  if (c.selfState) return `PC ${n.state?.(c.selfState) ?? c.selfState} ${c.op ?? ">="} ${c.value ?? 1}`;
  if (c.anyState) return `Any PC ${n.state?.(c.anyState) ?? c.anyState} ${c.op ?? ">="} ${c.value ?? 1}`;
  if (c.not?.anyState) return `No PC ${n.state?.(c.not.anyState) ?? c.not.anyState} ${c.not.op ?? ">="} ${c.not.value ?? 1}`;
  throw new Error(`Cannot express condition ${JSON.stringify(c)} in a cell.`);
}

/* ------------------------------------------------------------------ */
/*  Workbook -> template                                               */
/* ------------------------------------------------------------------ */

function rowsOf(sheets, name) {
  return (sheets[name] ?? []).map((r, i) => ({ ...r, __row: r.__row ?? i + 2 })).filter(r => Object.entries(r).some(([k, v]) => k !== "__row" && str(v) !== ""));
}

/**
 * @param {object} sheets   { [sheetName]: rowObject[] }
 * @param {object} options  { labels, participants, base (template being updated: keeps IDs for matching names) }
 * @returns {{ ok, template, errors:[{sheet,row,field,message}], warnings }}
 */
export function importWorkbook(sheets, { labels = null, participants = null, base = null } = {}) {
  const errors = [];
  const warnings = [];
  const E = (sheet, row, field, message) => errors.push({ sheet, row, field, message });
  const lookupApproach = approachLookup(labels);
  const refs = new Refs();

  // Challenge sheet: Field | Value
  const ch = {};
  for (const r of rowsOf(sheets, SHEETS.challenge)) {
    const f = str(r.Field);
    if (!f) continue;
    if (!CHALLENGE_FIELDS.includes(f)) { E(SHEETS.challenge, r.__row, f, `Unknown field "${f}".`); continue; }
    ch[f] = { value: r.Value, row: r.__row };
  }
  const cv = f => ch[f]?.value;
  if (!str(cv("Name"))) E(SHEETS.challenge, ch.Name?.row ?? 2, "Name", "The challenge needs a name.");
  const t = {
    id: str(cv("ID")) || base?.id || undefined,
    name: str(cv("Name")) || "Imported challenge",
    description: str(cv("Description")),
    gmNotes: str(cv("GM notes")),
    structure: { preset: str(cv("Structure")).toLowerCase() || "custom" },
    defaults: { tiers: [], dcs: {}, dice: {}, visibility: {}, natural: {} },
    rounds: {},
    phases: { preparation: {}, roundText: {}, consequences: {}, resolution: {} },
    resources: {},
    flags: {},
    preparations: [], actions: [], consequences: [], tracks: [], triggers: [], endings: [], fallbacks: [], texts: []
  };
  const roundsCell = str(cv("Rounds"));
  if (/^open/i.test(roundsCell)) t.rounds = { count: null, openEnded: true };
  else if (roundsCell) {
    if (!/^\d+$/.test(roundsCell)) E(SHEETS.challenge, ch.Rounds.row, "Rounds", `Rounds must be a whole number or "Open" (got "${roundsCell}").`);
    t.rounds = { count: Number(roundsCell), openEnded: false };
  }
  const tiersCell = str(cv("Tiers")) || "3";
  if (!ENUMS.Tiers.includes(tiersCell)) E(SHEETS.challenge, ch.Tiers?.row, "Tiers", `Tiers must be 3 or 5 (got "${tiersCell}").`);
  const five = tiersCell === "5";
  const tierLabel = (k, def) => str(cv(`${cap(k)} label`)) || def;
  t.defaults.tiers = [
    { key: "catastrophe", label: tierLabel("catastrophe", "Catastrophic failure"), enabled: five },
    { key: "failure", label: tierLabel("failure", "Failure"), enabled: true },
    { key: "partial", label: tierLabel("partial", "Partial success"), enabled: true },
    { key: "success", label: tierLabel("success", "Success"), enabled: true },
    { key: "exceptional", label: tierLabel("exceptional", "Exceptional success"), enabled: five }
  ];
  const numField = (f, target, key) => {
    const v = cv(f);
    if (str(v) === "") { target[key] = null; return; }
    if (!Number.isFinite(Number(v))) E(SHEETS.challenge, ch[f].row, f, `"${v}" is not a number.`);
    target[key] = Number(v);
  };
  numField("Failure DC", t.defaults.dcs, "failure");
  numField("Partial DC", t.defaults.dcs, "partial");
  numField("Success DC", t.defaults.dcs, "success");
  numField("Exceptional DC", t.defaults.dcs, "exceptional");
  if (t.defaults.dcs.partial === null) t.defaults.dcs.partial = 12;
  if (t.defaults.dcs.success === null) t.defaults.dcs.success = 15;
  const enumField = (f, list, map, target, key) => {
    const v = str(cv(f));
    if (!v) return;
    const hit = list.find(x => x.toLowerCase() === v.toLowerCase());
    if (!hit) { E(SHEETS.challenge, ch[f].row, f, `"${v}" is not one of: ${list.join(", ")}.`); return; }
    target[key] = map(hit);
  };
  enumField("DC visibility", ENUMS.DCVisibility, x => x.toLowerCase(), t.defaults.visibility, "dc");
  enumField("Tier names visible", ENUMS.YesNo, x => (x === "Yes" ? "public" : "hidden"), t.defaults.visibility, "tierName");
  enumField("Roll visibility", ENUMS.RollVisibility, x => x.toLowerCase(), t.defaults, "rollVisibility");
  enumField("Combat", ENUMS.Combat, x => x.toLowerCase(), t.defaults, "combat");
  for (const [f, key] of [["Benefit cap", "benefitCap"], ["Aid cap", "aidCap"], ["Bane cap", "baneCap"]]) {
    if (ch[f]) numField(f, t.defaults.dice, key);
  }
  if (ch["Post-roll hold"]) t.defaults.dice.postRollHold = yes(cv("Post-roll hold"));
  if (ch["Requires proficiency"]) t.defaults.requireProficiency = yes(cv("Requires proficiency"));
  t.phases.preparation.enabled = ch.Preparation ? !no(cv("Preparation")) : true;
  t.phases.preparation.text = str(cv("Preparation text"));
  for (let i = 1; i <= 5; i++) if (str(cv(`Round text ${i}`))) t.phases.roundText[i] = str(cv(`Round text ${i}`));
  t.phases.consequences.text = str(cv("Consequences text"));
  t.phases.resolution.text = str(cv("Resolution text"));
  if (ch["Starting supply"]) t.resources.supply = Number(cv("Starting supply")) || 0;
  for (const part of splitTop(cv("Starting flags"), ",")) {
    const [k, v] = part.split("=").map(x => x.trim());
    t.flags[k] = v === undefined ? true : /^false$/i.test(v) ? false : /^true$/i.test(v) ? true : v;
  }

  // ID allocation that keeps existing IDs on reimport when names match
  const baseIdByName = kind => {
    const list = kind === "action" ? (base ? allActions(base) : []) : kind === "consequence" ? base?.consequences ?? [] : kind === "track" ? base?.tracks ?? [] : kind === "trigger" ? base?.triggers ?? [] : kind === "ending" ? base?.endings ?? [] : kind === "fallback" ? base?.fallbacks ?? [] : base?.texts ?? [];
    const m = new Map();
    for (const x of list) {
      const k = str(x.name ?? x.title).toLowerCase();
      m.set(k, m.has(k) ? null : x.id); // ambiguous names never auto-match
    }
    return m;
  };
  const taken = { action: new Set(), consequence: new Set(), track: new Set(), trigger: new Set(), ending: new Set(), fallback: new Set(), clue: new Set() };
  const assignId = (kind, explicit, name, sheet, row, prefix = "") => {
    const ex = str(explicit);
    if (ex) {
      if (taken[kind].has(ex)) { E(sheet, row, "ID", `Duplicate ID "${ex}".`); return ex; }
      if (!/^[a-z0-9][a-z0-9-_]*$/i.test(ex)) E(sheet, row, "ID", `IDs may only contain letters, numbers, - and _ (got "${ex}").`);
      taken[kind].add(ex);
      return ex;
    }
    const keep = baseIdByName(kind).get(str(name).toLowerCase());
    if (keep && !taken[kind].has(keep)) { taken[kind].add(keep); return keep; }
    return uniqueId(name, taken[kind], prefix);
  };

  // First pass: register names so effects can refer forward
  const actionRows = rowsOf(sheets, SHEETS.actions);
  const pre = [];
  for (const r of actionRows) {
    const name = str(r.Name);
    if (!name) { E(SHEETS.actions, r.__row, "Name", "Every action needs a name."); continue; }
    const type = str(r.Type);
    const cat = ENUMS.Type.find(x => x.toLowerCase() === type.toLowerCase());
    if (!cat) { E(SHEETS.actions, r.__row, "Type", `"${type}" is not one of: ${ENUMS.Type.join(", ")}.`); continue; }
    const id = assignId("action", r.ID, name, SHEETS.actions, r.__row, cat === "Preparation" ? "prep" : "");
    refs.register("action", id, name);
    pre.push({ r, id, name, category: cat.toLowerCase() });
  }
  const consRows = rowsOf(sheets, SHEETS.consequences);
  const consIds = consRows.map(r => { const id = assignId("consequence", r.ID, str(r.Name), SHEETS.consequences, r.__row); refs.register("consequence", id, str(r.Name)); return id; });
  const trackRows = rowsOf(sheets, SHEETS.tracks);
  const trackIds = trackRows.map(r => { const id = assignId("track", r.ID, str(r.Name), SHEETS.tracks, r.__row); refs.register("track", id, str(r.Name)); return id; });
  const trigRows = rowsOf(sheets, SHEETS.triggers);
  const trigIds = trigRows.map(r => { const id = assignId("trigger", r.ID, str(r.Name), SHEETS.triggers, r.__row); refs.register("trigger", id, str(r.Name)); return id; });
  const clueRows = rowsOf(sheets, SHEETS.clues);
  const clueIds = clueRows.map(r => { const id = assignId("clue", r.ID, str(r.Title), SHEETS.clues, r.__row); refs.register("clue", id, str(r.Title)); return id; });
  const consName = id => str(consRows[consIds.indexOf(id)]?.Name) || id;

  // Actions: main sheet
  const actionById = {};
  for (const { r, id, name, category } of pre) {
    const S = SHEETS.actions, row = r.__row;
    const a = { id, name, category, description: str(r.Description), gmNotes: str(r["GM notes"]), approaches: [], dcs: {}, tiers: {}, outcomes: {} };
    const rounds = parseRounds(r.Rounds);
    if (rounds.error) E(S, row, "Rounds", rounds.error); else a.rounds = rounds.value;
    if (str(r.Deadline)) { if (!/^\d+$/.test(str(r.Deadline))) E(S, row, "Deadline", `Deadline must be a round number (got "${r.Deadline}").`); else a.deadline = Number(r.Deadline); }
    for (const [col, key] of [["Required", "required"], ["Passable", "passable"], ["Hidden", "hidden"], ["Persistent", "persistent"]]) {
      const v = str(r[col]);
      if (!v) continue;
      if (!yes(v) && !no(v)) E(S, row, col, `Use Yes or No (got "${v}").`);
      a[key] = yes(v);
    }
    if (str(r.Stages)) a.stages = Number(r.Stages);
    for (const [col, k] of [["Failure DC", "failure"], ["Partial DC", "partial"], ["Success DC", "success"], ["Exceptional DC", "exceptional"]]) {
      if (str(r[col]) === "") continue;
      if (!Number.isFinite(Number(r[col]))) { E(S, row, col, `"${r[col]}" is not a number.`); continue; }
      a.dcs[k] = Number(r[col]);
    }
    if (a.dcs.exceptional != null) a.tiers.exceptional = { enabled: true };
    if (str(r["Roll visibility"])) {
      const v = ENUMS.RollVisibility.find(x => x.toLowerCase() === str(r["Roll visibility"]).toLowerCase());
      if (!v) E(S, row, "Roll visibility", `"${r["Roll visibility"]}" is not one of: ${ENUMS.RollVisibility.join(", ")}.`); else a.rollVisibility = v.toLowerCase();
    }
    const apTaken = new Set();
    for (let i = 1; i <= APPROACH_SLOTS; i++) {
      const lab = str(r[`Approach ${i}`]);
      if (!lab) {
        for (const c of [`Abilities ${i}`, `Partial DC ${i}`, `Success DC ${i}`, `Hidden ${i}`]) if (str(r[c])) E(S, row, c, `Filled in without an Approach ${i}.`);
        continue;
      }
      const hit = lookupApproach(lab);
      if (!hit) { E(S, row, `Approach ${i}`, `Unknown skill, tool or ability "${lab}".`); continue; }
      const { abilities, bad } = parseAbilities(r[`Abilities ${i}`]);
      if (bad.length) E(S, row, `Abilities ${i}`, `Unknown ability "${bad.join(", ")}". Use STR, DEX, CON, INT, WIS or CHA.`);
      const ap = { id: uniqueId(hit.label, apTaken), kind: hit.kind, key: hit.key, abilities: hit.kind === "ability" && !abilities.length ? [hit.key] : abilities, dcs: {}, hidden: yes(r[`Hidden ${i}`]) };
      for (const [col, k] of [[`Partial DC ${i}`, "partial"], [`Success DC ${i}`, "success"]]) {
        if (str(r[col]) === "") continue;
        if (!Number.isFinite(Number(r[col]))) { E(S, row, col, `"${r[col]}" is not a number.`); continue; }
        ap.dcs[k] = Number(r[col]);
      }
      a.approaches.push(ap);
      refs.register(`approach:${id}`, ap.id, hit.label);
      refs.register(`approach:${id}`, ap.id, lab);
    }
    a._apTaken = apTaken;
    // outcome texts
    for (const [col, k] of [["Failure", "failure"], ["Partial", "partial"], ["Success", "success"], ["Exceptional", "exceptional"]]) {
      if (str(r[col]) === "-") a.outcomes[k] = { text: "" }; // a single dash means "no text"
      else if (str(r[col])) a.outcomes[k] = { text: str(r[col]) };
    }
    if (str(r.Unresolved)) a.unresolved = { text: str(r.Unresolved), effects: [] };
    if (str(r.Group)) {
      const g = str(r.Group);
      const q = splitTop(r["Group qualifies"] || "Partial, Success", ",").map(x => TIER_KEYS[x.toLowerCase()]).filter(Boolean);
      a.group = /%$/.test(g) ? { percent: Number(g.slice(0, -1)), qualify: q } : { count: Number(g), qualify: q };
      if (!q.length) E(S, row, "Group qualifies", "Name the tiers that count, e.g. \"Partial, Success\".");
    }
    a._when = r["Available when"];
    a._row = row;
    actionById[id] = a;
  }
  // Approach details (extra approaches or overrides)
  for (const r of rowsOf(sheets, SHEETS.approaches)) {
    const S = SHEETS.approaches, row = r.__row;
    const ar = refs.resolve("action", r.Action);
    if (ar.error) { E(S, row, "Action", ar.error); continue; }
    const a = actionById[ar.id];
    const hit = lookupApproach(r.Approach);
    if (!hit) { E(S, row, "Approach", `Unknown skill, tool or ability "${r.Approach}".`); continue; }
    let ap = a.approaches.find(x => x.kind === hit.kind && x.key === hit.key);
    const wantId = str(r.ID);
    if (!ap) {
      if (wantId && a._apTaken.has(wantId)) E(S, row, "ID", `Duplicate approach ID "${wantId}".`);
      ap = { id: wantId || uniqueId(hit.label, a._apTaken), kind: hit.kind, key: hit.key, abilities: [], dcs: {}, hidden: false };
      a._apTaken.add(ap.id);
      a.approaches.push(ap);
      refs.register(`approach:${a.id}`, ap.id, hit.label);
    } else if (wantId && wantId !== ap.id) {
      E(S, row, "ID", `This approach is already listed on the Actions sheet; give the ID there or remove the duplicate.`);
    }
    if (str(r.Abilities)) {
      const { abilities, bad } = parseAbilities(r.Abilities);
      if (bad.length) E(S, row, "Abilities", `Unknown ability "${bad.join(", ")}".`);
      ap.abilities = abilities;
    }
    for (const [col, k] of [["Failure DC", "failure"], ["Partial DC", "partial"], ["Success DC", "success"], ["Exceptional DC", "exceptional"]]) {
      if (str(r[col]) === "") continue;
      if (!Number.isFinite(Number(r[col]))) { E(S, row, col, `"${r[col]}" is not a number.`); continue; }
      ap.dcs[k] = Number(r[col]);
    }
    if (str(r.Hidden)) ap.hidden = yes(r.Hidden);
    if (str(r["Requires proficiency"])) ap.requireProficiency = yes(r["Requires proficiency"]);
  }
  // Effects sheet: rows replace the default effects for that tier
  const effectRows = {};
  for (const r of rowsOf(sheets, SHEETS.effects)) {
    const S = SHEETS.effects, row = r.__row;
    const ar = refs.resolve("action", r.Action);
    if (ar.error) { E(S, row, "Action", ar.error); continue; }
    const tk = TIER_KEYS[str(r.Tier).toLowerCase()];
    if (!tk) { E(S, row, "Tier", `"${r.Tier}" is not one of: ${ENUMS.Tier.join(", ")}.`); continue; }
    const { effects, errors: pe } = parseEffects(r.Effects, refs, { selfId: ar.id, consequenceName: consName });
    for (const m of pe) E(S, row, "Effects", m);
    const vis = str(r.Visibility) ? VIS[str(r.Visibility).toLowerCase()] : null;
    if (str(r.Visibility) && !vis) E(S, row, "Visibility", `"${r.Visibility}" is not one of: ${ENUMS.Visibility.join(", ")}.`);
    const key = `${ar.id}|${tk}`;
    if (effectRows[key]) E(S, row, "Tier", `${r.Action} / ${r.Tier} already has an Effects row (row ${effectRows[key].row}). Put all of its effects in one cell.`);
    effectRows[key] = { effects, vis, row };
  }
  for (const a of Object.values(actionById)) {
    const defaults = CATEGORY_DEFAULTS[a.category].outcomes;
    const enabled = ["failure", "partial", "success", ...(a.tiers.exceptional?.enabled || five ? ["exceptional"] : []), ...(five ? ["catastrophe"] : [])];
    for (const k of enabled) {
      const er = effectRows[`${a.id}|${k}`];
      const text = a.outcomes[k]?.text ?? defaults[k]?.text ?? defaults.success?.text ?? "";
      a.outcomes[k] = { text, effects: er ? er.effects : clone((defaults[k] ?? (k === "exceptional" ? defaults.success : defaults.failure)).effects) };
    }
    const ur = effectRows[`${a.id}|unresolved`];
    if (ur || a.unresolved) a.unresolved = { text: a.unresolved?.text ?? "", effects: ur?.effects ?? [], ...(ur?.vis ? { visibility: ur.vis } : {}) };
    if (str(a._when)) {
      try { a.when = parseCriteria(a._when, refs); } catch (e) { E(SHEETS.actions, a._row, "Available when", e.message); }
    }
    delete a._when; delete a._row; delete a._apTaken;
    (a.category === "preparation" ? t.preparations : t.actions).push(a);
  }
  // Consequences
  consRows.forEach((r, i) => {
    const S = SHEETS.consequences, row = r.__row;
    const c = { id: consIds[i], name: str(r.Name) || consIds[i], playerText: str(r["Player text"]), gmText: str(r["GM text"]) };
    const tg = str(r.Targets);
    if (tg) { const v = ENUMS.Targets.find(x => x.toLowerCase() === tg.toLowerCase()); if (!v) E(S, row, "Targets", `"${tg}" is not one of: ${ENUMS.Targets.join(", ")}.`); else c.targets = v.toLowerCase(); }
    const tm = str(r.Timing);
    if (tm) {
      const m = tm.match(/^round\s+(\d+)$/i);
      if (m) c.timing = { round: Number(m[1]) };
      else {
        const map = { immediate: "immediate", "round close": "roundClose", "after challenge": "afterChallenge", "future encounter": "encounter" };
        if (!map[tm.toLowerCase()]) E(S, row, "Timing", `"${tm}" is not one of: ${ENUMS.Timing.join(", ")}.`); else c.timing = map[tm.toLowerCase()];
      }
    }
    if (str(r.Save)) {
      const ab = parseAbilities(r.Save);
      if (ab.bad.length || ab.abilities.length !== 1) E(S, row, "Save", `"${r.Save}" is not an ability.`);
      const os = str(r["On save"]) || "No effect";
      const on = { "no effect": "none", half: "half", full: "full" }[os.toLowerCase()];
      if (!on) E(S, row, "On save", `"${os}" is not one of: ${ENUMS.OnSave.join(", ")}.`);
      if (!Number.isFinite(Number(r["Save DC"])) || str(r["Save DC"]) === "") E(S, row, "Save DC", "A save needs a DC.");
      c.save = { ability: ab.abilities[0], dc: Number(r["Save DC"]), onSuccess: on };
    }
    if (str(r.Damage)) {
      if (!/^[0-9d+\-*/() ]+$/i.test(str(r.Damage))) E(S, row, "Damage", `"${r.Damage}" is not a dice formula like 1d6 or 2d4+1.`);
      c.damage = { formula: str(r.Damage), type: str(r["Damage type"]).toLowerCase() || null };
      if (str(r["Shared roll"])) c.damage.shared = yes(r["Shared roll"]);
    }
    if (str(r.Conditions)) c.conditions = splitTop(r.Conditions, ",").map(x => { const m = x.match(/^(.+?)(?:\s*\((\d+)\s*rounds?\))?$/i); return m[2] ? { status: m[1].trim().toLowerCase(), rounds: Number(m[2]) } : { status: m[1].trim().toLowerCase() }; });
    if (str(r.Enemy)) c.enemies = { actorName: str(r.Enemy), actorUuid: null, count: Number(r["Enemy count"] || 1) };
    if (str(r.Encounter)) c.encounter = str(r.Encounter);
    const vis = str(r.Visibility);
    if (vis) { if (!VIS[vis.toLowerCase()]) E(S, row, "Visibility", `"${vis}" is not one of: ${ENUMS.Visibility.join(", ")}.`); else c.visibility = VIS[vis.toLowerCase()]; }
    const rep = str(r.Repeat);
    if (rep) { const m = { "every time": "every", once: "once", "each round": "perRound", "at deadline": "deadline" }[rep.toLowerCase()]; if (!m) E(S, row, "Repeat", `"${rep}" is not one of: ${ENUMS.ConsRepeat.join(", ")}.`); else c.repeat = m; }
    if (str(r["Requires actual loss"])) c.requireActualLoss = yes(r["Requires actual loss"]);
    t.consequences.push(c);
  });
  // Tracks
  trackRows.forEach((r, i) => {
    const tr = { id: trackIds[i], name: str(r.Name), start: num(r.Start) ?? 0, min: num(r.Min) ?? 0, max: num(r.Max), visibility: no(r.Visible) ? "gm" : "public", carryTo: null };
    if (str(r["Carry to"])) { const x = refs.resolve("track", r["Carry to"]); if (x.error) E(SHEETS.tracks, r.__row, "Carry to", x.error); else tr.carryTo = x.id; }
    t.tracks.push(tr);
  });
  // Triggers
  trigRows.forEach((r, i) => {
    const S = SHEETS.triggers, row = r.__row;
    const tr = { id: trigIds[i], name: str(r.Name), priority: num(r.Priority) ?? 50, limit: num(r.Limit), visibility: VIS[str(r.Visibility).toLowerCase()] ?? "gm" };
    const rd = str(r.Round).toLowerCase();
    tr.round = !rd || rd === "each" ? "each" : Number(rd);
    const rep = str(r.Repeat) || "Once";
    tr.repeat = { once: "once", "each round": "perRound", "at deadline": "deadline" }[rep.toLowerCase()];
    if (!tr.repeat) E(S, row, "Repeat", `"${rep}" is not one of: ${ENUMS.Repeat.join(", ")}.`);
    try { tr.when = parseCriteria(r.When, refs); } catch (e) { E(S, row, "When", e.message); }
    const pe = parseEffects(r.Effects, refs, { consequenceName: consName });
    for (const m of pe.errors) E(S, row, "Effects", m);
    tr.effects = pe.effects;
    t.triggers.push(tr);
  });
  // Clues
  clueRows.forEach((r, i) => t.texts.push({ id: clueIds[i], title: str(r.Title), text: str(r.Text), visibility: VIS[str(r.Visibility).toLowerCase()] === "public" ? "public" : "hidden" }));
  // Endings
  const endingRows = rowsOf(sheets, SHEETS.endings);
  endingRows.forEach(r => {
    const S = SHEETS.endings, row = r.__row;
    const id = assignId("ending", r.ID, str(r.Name), S, row);
    refs.register("ending", id, str(r.Name));
    const kind = str(r.Kind) || "Neutral";
    const k = ENUMS.Kind.find(x => x.toLowerCase() === kind.toLowerCase());
    if (!k) E(S, row, "Kind", `"${kind}" is not one of: ${ENUMS.Kind.join(", ")}.`);
    const e = { id, name: str(r.Name), kind: (k ?? "Neutral").toLowerCase(), priority: num(r.Priority) ?? 50, playerText: str(r["Player text"]), gmText: str(r["GM text"]) };
    if (yes(r.Retreat) || e.kind === "retreat") e.retreat = true;
    try { const w = parseCriteria(r.When, refs); if (w) e.when = w; } catch (er) { E(S, row, "When", er.message); }
    t.endings.push(e);
  });
  for (const r of rowsOf(sheets, SHEETS.extras)) {
    const S = SHEETS.extras, row = r.__row;
    const er = refs.resolve("ending", r.Ending);
    if (er.error) { E(S, row, "Ending", er.error); continue; }
    const e = t.endings.find(x => x.id === er.id);
    let when = null;
    try { when = parseCriteria(r.When, refs); } catch (x) { E(S, row, "When", x.message); }
    e.variants = [...(e.variants ?? []), { when, playerText: str(r["Player text"]), visibility: VIS[str(r.Visibility).toLowerCase()] ?? "public" }];
  }
  // Fallbacks
  for (const r of rowsOf(sheets, SHEETS.fallbacks)) {
    const S = SHEETS.fallbacks, row = r.__row;
    const id = assignId("fallback", r.ID, str(r.Name), S, row);
    const f = { id, name: str(r.Name), gmText: str(r["GM text"]), effects: [] };
    const c = str(r.Cost);
    if (c) {
      let m;
      const cost = { label: str(r["Cost label"]) || c, who: "party" };
      if ((m = c.match(/^resource\s+(\S+)\s+([+-]?\d+)$/i))) cost.resource = { key: m[1], delta: Number(m[2]) };
      else if ((m = c.match(/^lose item\s+(.+)$/i))) cost.loseItem = m[1];
      else if ((m = c.match(/^consequence\s+(.+)$/i))) { const x = refs.resolve("consequence", m[1]); if (x.error) E(S, row, "Cost", x.error); else cost.consequence = x.id; }
      else E(S, row, "Cost", `Write "Resource supply -1", "Lose item <name>" or "Consequence <name>" (got "${c}").`);
      f.cost = cost;
    }
    const pe = parseEffects(r.Effects, refs, { consequenceName: consName });
    for (const msg of pe.errors) E(S, row, "Effects", msg);
    f.effects = pe.effects;
    t.fallbacks.push(f);
  }
  if (!t.preparations.length && !t.actions.length) E(SHEETS.actions, 2, "Name", "The workbook has no actions.");

  const template = normalizeTemplate(t);
  if (!errors.length) {
    const v = validateTemplate(template, { participants });
    for (const e of v.errors) errors.push({ sheet: sheetForPath(e.path), row: rowForPath(e.path, sheets), field: e.path, message: e.message });
    warnings.push(...v.warnings.map(w => ({ sheet: sheetForPath(w.path), row: rowForPath(w.path, sheets), field: w.path, message: w.message })));
  }
  return { ok: errors.length === 0, template, errors, warnings };
}

function sheetForPath(path) {
  if (path.startsWith("actions") || path.startsWith("preparations")) return SHEETS.actions;
  if (path.startsWith("consequences")) return SHEETS.consequences;
  if (path.startsWith("tracks")) return SHEETS.tracks;
  if (path.startsWith("triggers")) return SHEETS.triggers;
  if (path.startsWith("endings")) return SHEETS.endings;
  if (path.startsWith("fallbacks")) return SHEETS.fallbacks;
  return SHEETS.challenge;
}

function rowForPath(path, sheets) {
  const m = path.match(/^\w+\[(.+?)\]/);
  if (!m) return null;
  const sheet = sheets[sheetForPath(path)] ?? [];
  const idx = sheet.findIndex(r => str(r.Name ?? r.Title) === m[1]);
  return idx >= 0 ? (sheet[idx].__row ?? idx + 2) : null;
}

/* ------------------------------------------------------------------ */
/*  Template -> workbook rows                                           */
/* ------------------------------------------------------------------ */

export function exportWorkbookRows(tpl) {
  const t = normalizeTemplate(clone(tpl));
  const nameOf = new Map(allActions(t).map(a => [a.id, a.name]));
  const dupNames = new Set([...nameOf.values()].filter((n, i, arr) => arr.indexOf(n) !== i));
  const names = {
    action: id => (dupNames.has(nameOf.get(id)) ? id : nameOf.get(id) ?? id),
    state: id => (t.states ?? []).find(x => x.id === id)?.name ?? id,
    track: id => t.tracks.find(x => x.id === id)?.name ?? id,
    consequence: id => t.consequences.find(x => x.id === id)?.name ?? id,
    trigger: id => t.triggers.find(x => x.id === id)?.name ?? id,
    clue: id => t.texts.find(x => x.id === id)?.title ?? id,
    approach: (aid, apid) => {
      const ap = allActions(t).find(a => a.id === aid)?.approaches.find(x => x.id === apid);
      return ap ? (ap.kind === "skill" ? SKILLS[ap.key] : ap.kind === "tool" ? TOOLS[ap.key] : ABILITY_LABELS[ap.key]) : apid;
    }
  };
  const textCell = o => (o === undefined ? "" : o.text === "" ? "-" : o.text);
  const apLabel = ap => (ap.kind === "skill" ? SKILLS[ap.key] : ap.kind === "tool" ? TOOLS[ap.key] : ABILITY_LABELS[ap.key]) ?? ap.key;
  const abil = list => (list ?? []).map(a => ABILITY_SHORT[a]).join("/");
  const five = t.defaults.tiers.find(x => x.key === "exceptional").enabled && t.defaults.tiers.find(x => x.key === "catastrophe").enabled;
  const challenge = [
    ["ID", t.id], ["Name", t.name], ["Description", t.description], ["GM notes", t.gmNotes],
    ["Rounds", t.rounds.openEnded ? "Open" : t.rounds.count], ["Tiers", five ? "5" : "3"],
    ["Failure DC", t.defaults.dcs.failure ?? ""], ["Partial DC", t.defaults.dcs.partial ?? ""], ["Success DC", t.defaults.dcs.success ?? ""], ["Exceptional DC", t.defaults.dcs.exceptional ?? ""],
    ...t.defaults.tiers.map(x => [`${cap(x.key)} label`, x.label]),
    ["DC visibility", cap(t.defaults.visibility.dc)], ["Tier names visible", t.defaults.visibility.tierName === "public" ? "Yes" : "No"],
    ["Roll visibility", cap(t.defaults.rollVisibility ?? "public")],
    ["Benefit cap", t.defaults.dice.benefitCap ?? ""], ["Aid cap", t.defaults.dice.aidCap ?? ""], ["Bane cap", t.defaults.dice.baneCap ?? ""],
    ["Post-roll hold", t.defaults.dice.postRollHold ? "Yes" : "No"], ["Requires proficiency", t.defaults.requireProficiency ? "Yes" : "No"],
    ["Preparation", t.phases.preparation.enabled ? "Yes" : "No"], ["Preparation text", t.phases.preparation.text],
    ...[1, 2, 3, 4, 5].map(i => [`Round text ${i}`, t.phases.roundText?.[i] ?? ""]),
    ["Consequences text", t.phases.consequences.text], ["Resolution text", t.phases.resolution.text],
    ["Starting supply", t.resources.supply ?? 0], ["Starting flags", Object.entries(t.flags).map(([k, v]) => `${k}=${v}`).join(", ")],
    ["Structure", t.structure?.preset ?? "custom"], ["Combat", cap(t.defaults.combat ?? "pause")]
  ].map(([Field, Value]) => ({ Field, Value: Value ?? "" }));
  const actions = [];
  const approaches = [];
  const effects = [];
  for (const a of allActions(t)) {
    const r = Object.fromEntries(ACTION_COLUMNS.map(c => [c, ""]));
    Object.assign(r, {
      ID: a.id, Name: a.name, Type: cap(a.category), Rounds: formatRounds(a.rounds), Deadline: a.deadline ?? "",
      Required: a.required ? "Yes" : "No", Passable: a.passable ? "Yes" : "No", Hidden: a.hidden ? "Yes" : "No", Persistent: a.persistent ? "Yes" : "No",
      Stages: a.stages > 1 ? a.stages : "", "Available when": a.when ? formatCriteria(a.when, names) : "",
      Description: a.description, "Partial DC": a.dcs.partial ?? "", "Success DC": a.dcs.success ?? "", "Exceptional DC": a.dcs.exceptional ?? "", "Failure DC": a.dcs.failure ?? "",
      Failure: textCell(a.outcomes.failure), Partial: textCell(a.outcomes.partial), Success: textCell(a.outcomes.success), Exceptional: textCell(a.outcomes.exceptional),
      Unresolved: a.unresolved?.text ?? "", "Roll visibility": a.rollVisibility ? cap(a.rollVisibility) : "", "GM notes": a.gmNotes
    });
    if (a.group) { r.Group = a.group.percent != null ? `${a.group.percent}%` : a.group.count; r["Group qualifies"] = a.group.qualify.map(cap).join(", "); }
    const slotTaken = new Set();
    let slot = 0;
    a.approaches.forEach((ap) => {
      const generated = uniqueId(apLabel(ap), new Set(slotTaken));
      const fitsSlot = slot < APPROACH_SLOTS && ap.dcs.failure == null && ap.dcs.exceptional == null && ap.requireProficiency == null && generated === ap.id;
      if (fitsSlot) {
        slotTaken.add(ap.id);
        const i = slot++;
        r[`Approach ${i + 1}`] = apLabel(ap); r[`Abilities ${i + 1}`] = abil(ap.abilities);
        r[`Partial DC ${i + 1}`] = ap.dcs.partial ?? ""; r[`Success DC ${i + 1}`] = ap.dcs.success ?? ""; r[`Hidden ${i + 1}`] = ap.hidden ? "Yes" : "";
      } else {
        slotTaken.add(ap.id);
        approaches.push({ Action: names.action(a.id), Approach: apLabel(ap), ID: ap.id, Abilities: abil(ap.abilities), "Failure DC": ap.dcs.failure ?? "", "Partial DC": ap.dcs.partial ?? "", "Success DC": ap.dcs.success ?? "", "Exceptional DC": ap.dcs.exceptional ?? "", Hidden: ap.hidden ? "Yes" : "No", "Requires proficiency": ap.requireProficiency == null ? "" : ap.requireProficiency ? "Yes" : "No" });
      }
    });
    actions.push(r);
    const defaults = CATEGORY_DEFAULTS[a.category].outcomes;
    for (const [k, o] of Object.entries(a.outcomes)) {
      const def = defaults[k] ?? (k === "exceptional" ? defaults.success : defaults.failure);
      if (JSON.stringify(o.effects ?? []) !== JSON.stringify(def?.effects ?? [])) effects.push({ Action: names.action(a.id), Tier: cap(k), Effects: formatEffects(o.effects, names), Visibility: "" });
    }
    if (a.unresolved?.effects?.length || a.unresolved?.visibility) effects.push({ Action: names.action(a.id), Tier: "Unresolved", Effects: formatEffects(a.unresolved.effects, names), Visibility: a.unresolved.visibility ? ({ gm: "GM only", public: "Public", private: "Private" })[a.unresolved.visibility] : "" });
  }
  const timing = tm => typeof tm === "object" ? `Round ${tm.round}` : ({ immediate: "Immediate", roundClose: "Round close", afterChallenge: "After challenge", encounter: "Future encounter" })[tm];
  const consequences = t.consequences.map(c => ({
    ID: c.id, Name: c.name, Targets: Array.isArray(c.targets) ? "Party" : cap(c.targets), Timing: timing(c.timing),
    Save: c.save ? ABILITY_SHORT[c.save.ability] : "", "Save DC": c.save?.dc ?? "", "On save": c.save ? ({ none: "No effect", half: "Half", full: "Full" })[c.save.onSuccess ?? "none"] : "",
    Damage: c.damage?.formula ?? "", "Damage type": c.damage?.type ?? "", "Shared roll": c.damage ? (c.damage.shared === false ? "No" : c.damage.shared === true ? "Yes" : "") : "",
    Conditions: (c.conditions ?? []).map(x => x.rounds ? `${x.status} (${x.rounds} rounds)` : x.status).join(", "),
    Enemy: c.enemies?.actorName ?? "", "Enemy count": c.enemies?.count ?? "", Encounter: c.encounter ?? "",
    Visibility: ({ gm: "GM only", public: "Public", private: "Private" })[c.visibility], Repeat: ({ every: "Every time", once: "Once", perRound: "Each round", deadline: "At deadline" })[c.repeat],
    "Requires actual loss": c.requireActualLoss ? "Yes" : "", "Player text": c.playerText, "GM text": c.gmText
  }));
  const tracks = t.tracks.map(x => ({ ID: x.id, Name: x.name, Start: x.start, Min: x.min ?? "", Max: x.max ?? "", Visible: x.visibility === "gm" ? "No" : "Yes", "Carry to": x.carryTo ? names.track(x.carryTo) : "" }));
  const triggers = t.triggers.map(x => ({ ID: x.id, Name: x.name ?? x.id, Round: x.round ?? "each", Repeat: ({ once: "Once", perRound: "Each round", deadline: "At deadline" })[x.repeat], Limit: x.limit ?? "", When: x.when ? formatCriteria(x.when, names) : "", Effects: formatEffects(x.effects, names), Priority: x.priority, Visibility: ({ gm: "GM only", public: "Public", private: "Private" })[x.visibility] }));
  const endings = t.endings.map(e => ({ ID: e.id, Name: e.name, Kind: cap(e.kind), Priority: e.priority, When: e.when ? formatCriteria(e.when, names) : "", Retreat: e.retreat ? "Yes" : "No", "Player text": e.playerText, "GM text": e.gmText }));
  const extras = t.endings.flatMap(e => (e.variants ?? []).map(v => ({ Ending: e.name, When: formatCriteria(v.when, names), "Player text": v.playerText, Visibility: ({ gm: "GM only", public: "Public", private: "Private" })[v.visibility ?? "public"] })));
  const fallbacks = t.fallbacks.map(f => ({
    ID: f.id, Name: f.name,
    Cost: f.cost ? (f.cost.resource ? `Resource ${f.cost.resource.key} ${f.cost.resource.delta}` : f.cost.loseItem ? `Lose item ${f.cost.loseItem}` : `Consequence ${names.consequence(f.cost.consequence)}`) : "",
    "Cost label": f.cost?.label ?? "", Effects: formatEffects(f.effects, names), "GM text": f.gmText ?? ""
  }));
  const clues = t.texts.map(c => ({ ID: c.id, Title: c.title, Text: c.text, Visibility: c.visibility === "public" ? "Public" : "GM only" }));
  return {
    [SHEETS.challenge]: challenge, [SHEETS.actions]: actions, [SHEETS.approaches]: approaches, [SHEETS.effects]: effects,
    [SHEETS.consequences]: consequences, [SHEETS.tracks]: tracks, [SHEETS.triggers]: triggers, [SHEETS.endings]: endings,
    [SHEETS.extras]: extras, [SHEETS.fallbacks]: fallbacks, [SHEETS.clues]: clues
  };
}

/* ------------------------------------------------------------------ */
/*  Reimport: diff and merge                                           */
/* ------------------------------------------------------------------ */

/**
 * Compare a stored template with a fresh import. Rows are matched by ID; a changed name on a matching ID is a
 * rename. Rows without a match on either side are additions/removals; when an unmatched pair has the same
 * category the GM is asked to match them (ambiguous) instead of guessing.
 */
export function diffTemplates(oldT, newT) {
  const oldA = new Map(allActions(oldT).map(a => [a.id, a]));
  const newA = new Map(allActions(newT).map(a => [a.id, a]));
  const added = [], removed = [], edited = [], renamed = [];
  for (const [id, a] of newA) {
    const o = oldA.get(id);
    if (!o) { added.push({ id, name: a.name, category: a.category }); continue; }
    if (o.name !== a.name) renamed.push({ id, from: o.name, to: a.name });
    const strip = x => JSON.stringify({ ...x, name: undefined });
    if (strip(o) !== strip(a)) edited.push({ id, name: a.name, fields: changedFields(o, a) });
  }
  for (const [id, a] of oldA) if (!newA.has(id)) removed.push({ id, name: a.name, category: a.category });
  const ambiguous = [];
  for (const r of removed) {
    const cands = added.filter(x => x.category === r.category);
    if (cands.length) ambiguous.push({ oldId: r.id, oldName: r.name, candidates: cands.map(c => ({ id: c.id, name: c.name })) });
  }
  // references that would dangle if the removals were accepted
  const broken = [];
  const removedIds = new Set(removed.map(r => r.id));
  for (const a of allActions(newT)) for (const [k, o] of Object.entries(a.outcomes)) for (const e of o.effects ?? []) if (e.target && removedIds.has(e.target) && !newA.has(e.target)) broken.push({ in: a.name, tier: k, target: e.target });
  return { added, removed, edited, renamed, ambiguous, broken };
}

function changedFields(a, b) {
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].filter(k => JSON.stringify(a[k]) !== JSON.stringify(b[k]));
}

/**
 * Merge selected changes. `accept` lists action IDs whose additions/edits/removals to take; `matches` maps a new
 * row ID to the old ID it replaces (preserving the old ID for a rename). Refuses to commit dangling references.
 */
export function mergeTemplates(oldT, newT, { accept = null, matches = {} } = {}) {
  const merged = clone(oldT);
  const take = id => accept === null || accept.includes(id);
  // apply manual matches: the new row keeps the old ID
  const remapped = clone(newT);
  for (const [newId, oldId] of Object.entries(matches)) {
    for (const list of [remapped.preparations, remapped.actions]) {
      const a = list.find(x => x.id === newId);
      if (a) a.id = oldId;
    }
    const swap = e => { if (e.target === newId) e.target = oldId; if (e.type === "cost") (e.then ?? []).forEach(swap); if (e.type === "reveal") e.key = e.key.replace(`:${newId}:`, `:${oldId}:`).replace(new RegExp(`^(\\w+):${newId}$`), `$1:${oldId}`); };
    for (const a of allActions(remapped)) for (const o of Object.values(a.outcomes)) (o.effects ?? []).forEach(swap);
  }
  const d = diffTemplates(merged, remapped);
  for (const listName of ["preparations", "actions"]) {
    const newList = remapped[listName];
    const out = [];
    for (const a of newList) {
      const old = merged[listName].find(x => x.id === a.id);
      if (!old) { if (take(a.id)) out.push(a); continue; }
      out.push(take(a.id) ? a : old);
    }
    for (const old of merged[listName]) if (!newList.some(x => x.id === old.id) && !take(old.id)) out.push(old);
    merged[listName] = out;
  }
  for (const k of ["consequences", "tracks", "triggers", "endings", "fallbacks", "texts"]) {
    const byId = new Map(merged[k].map(x => [x.id, x]));
    for (const x of remapped[k]) byId.set(x.id, x);
    merged[k] = [...byId.values()];
  }
  for (const k of ["name", "description", "gmNotes", "defaults", "rounds", "phases", "resources", "flags"]) merged[k] = clone(remapped[k]);
  const v = validateTemplate(normalizeTemplate(merged));
  if (!v.ok) return { ok: false, errors: v.errors, diff: d };
  return { ok: true, template: normalizeTemplate(merged), diff: d };
}
