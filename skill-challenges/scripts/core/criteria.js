/**
 * Criteria language used by endings, triggers, availability and costs.
 *   { all: [c...] } | { any: [c...] } | { not: c }
 *   { action: id, is: "resolved"|"unresolved"|"attempted"|"unattempted"|"available", stage?: n }
 *   { track: id, op: ">="|"<="|">"|"<"|"==", value: n }
 *   { flag: key, eq?: value }            (eq defaults to true)
 *   { resource: key, op, value }
 *   { item: name }                        party owns item
 *   { round: n } | { roundAtLeast: n }
 *   { finalRoundClosing: true }           this boundary closes the authored final round
 *   { allRequiredResolved: true }
 *   { always: true }
 *   { selfState: id, op, value }         the acting PC's condition (extra.pid)
 *   { anyState: id, op, value }          any participant's condition
 * Evaluated against current values only (crossing a threshold mid-round secures nothing).
 */
import { evalStateAtom } from "./states.js";
export function evaluate(c, run, extra = {}) {
  if (c === null || c === undefined) return true;
  if (Array.isArray(c)) return c.every(x => evaluate(x, run, extra));
  if (c.always) return true;
  if (c.all) return c.all.every(x => evaluate(x, run, extra));
  if (c.any) return c.any.some(x => evaluate(x, run, extra));
  if (c.not) return !evaluate(c.not, run, extra);
  if (c.action) {
    const st = run.actions[c.action];
    if (!st) return false;
    switch (c.is ?? "resolved") {
      case "resolved": return !!st.resolved && (c.stage == null || st.stage >= c.stage);
      case "unresolved": return !st.resolved;
      case "attempted": return st.attempts.length > 0;
      case "unattempted": return st.attempts.length === 0;
      case "available": return !!extra.isAvailable?.(c.action);
      default: return false;
    }
  }
  if (c.track) return compare(run.tracks[c.track] ?? 0, c.op ?? ">=", c.value);
  if (c.flag) return (run.flags[c.flag] ?? false) === (c.eq ?? true);
  if (c.resource) return compare(run.resources[c.resource] ?? 0, c.op ?? ">=", c.value ?? 1);
  if (c.item) return run.items.some(i => i.name === c.item && !i.lost);
  if (c.round != null) return run.round === c.round;
  if (c.roundAtLeast != null) return run.round >= c.roundAtLeast;
  if (c.finalRoundClosing) return !!extra.finalRoundClosing;
  if (c.selfState || c.anyState) return !!evalStateAtom(c, run, extra);
  if (c.allRequiredResolved) {
    return run.def.actions.filter(a => a.required).every(a => run.actions[a.id]?.resolved);
  }
  return false;
}

export function compare(a, op, b) {
  switch (op) {
    case ">=": return a >= b;
    case "<=": return a <= b;
    case ">": return a > b;
    case "<": return a < b;
    case "==": case "=": return a === b;
    case "!=": return a !== b;
    default: return false;
  }
}

/** Human summary used in the editor and in GM previews. */
export function describe(c, def) {
  if (!c) return "always";
  if (c.always) return "always";
  if (c.all) return c.all.map(x => describe(x, def)).join(" AND ");
  if (c.any) return "(" + c.any.map(x => describe(x, def)).join(" OR ") + ")";
  if (c.not) return `NOT ${describe(c.not, def)}`;
  const actionName = id => [...(def?.preparations ?? []), ...(def?.actions ?? [])].find(a => a.id === id)?.name ?? id;
  if (c.action) return `${actionName(c.action)} is ${c.is ?? "resolved"}`;
  if (c.track) return `${def?.tracks?.find(t => t.id === c.track)?.name ?? c.track} ${c.op ?? ">="} ${c.value}`;
  if (c.flag) return `${c.flag}${c.eq === false ? " is false" : ""}`;
  if (c.resource) return `${c.resource} ${c.op ?? ">="} ${c.value ?? 1}`;
  if (c.item) return `party has ${c.item}`;
  if (c.round != null) return `round ${c.round}`;
  if (c.roundAtLeast != null) return `round ≥ ${c.roundAtLeast}`;
  if (c.finalRoundClosing) return "the final round closes";
  if (c.allRequiredResolved) return "every required action is resolved";
  const stName = id => def?.states?.find(s => s.id === id)?.name ?? id;
  if (c.selfState) return `this PC's ${stName(c.selfState)} ${c.op ?? ">="} ${c.value ?? 1}`;
  if (c.anyState) return `any PC's ${stName(c.anyState)} ${c.op ?? ">="} ${c.value ?? 1}`;
  return JSON.stringify(c);
}

/** Collect action/track ids referenced in a criteria tree (for reference validation). */
export function references(c, out = { actions: new Set(), tracks: new Set() }) {
  if (!c || typeof c !== "object") return out;
  if (Array.isArray(c)) { c.forEach(x => references(x, out)); return out; }
  for (const k of ["all", "any"]) if (c[k]) c[k].forEach(x => references(x, out));
  if (c.not) references(c.not, out);
  if (c.action) out.actions.add(c.action);
  if (c.track) out.tracks.add(c.track);
  return out;
}
