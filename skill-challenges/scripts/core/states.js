/**
 * Per-character conditions ("states" in the template, to keep them apart from Foundry status conditions):
 * small counters such as Fragmentation 0–3, Isolated 0–1, Hypnosis 0–4 or Possession 0–3.
 *
 *   template.states = [{ id, name, max, visibility: "self"|"party"|"gm", levels: [{ at, text }],
 *                        bane: { at, count, tags?: [..], oncePerRound?: bool } }]
 *   run.states = { [pid]: { [stateId]: n } }
 *
 * Effects:   { type: "state", state, delta | set, to }      (phrase: Condition <name> +1 [to self|party])
 * Criteria:  { selfState, op, value }   the acting PC       (phrase: PC <name> >= 1)
 *            { anyState, op, value }    any participant     (phrase: Any PC <name> >= 1 / No PC <name> >= 1)
 */
import { compare } from "./criteria.js";

export function stateDefs(def) { return def?.states ?? []; }
export function findState(def, id) { return stateDefs(def).find(s => s.id === id); }
export function stateValue(run, pid, id) { return run.states?.[pid]?.[id] ?? 0; }

export function normalizeState(s) {
  return { visibility: "self", max: 3, levels: [], bane: null, ...s };
}

export function initStates(run, pid) {
  run.states ??= {};
  run.states[pid] ??= {};
  for (const s of stateDefs(run.def)) run.states[pid][s.id] ??= 0;
}

/** Describe the current level of a state for one PC (the highest level text at or below the value). */
export function levelText(sdef, value) {
  const lv = [...(sdef.levels ?? [])].filter(l => value >= l.at).sort((a, b) => b.at - a.at)[0];
  return lv?.text ?? "";
}

export function audienceFor(sdef, pid) {
  if (sdef.visibility === "party") return null;
  if (sdef.visibility === "gm") return { pids: [], gm: true };
  return { pids: [pid], gm: true };
}

/** Change one PC's state. Returns { before, after }. */
export function changeState(run, ctx, pid, id, { delta = 0, set = null } = {}, source = {}, logFn) {
  const sdef = findState(run.def, id);
  if (!sdef || !run.participants[pid]) return null;
  initStates(run, pid);
  const before = run.states[pid][id] ?? 0;
  const raw = set !== null && set !== undefined ? Number(set) : before + Number(delta);
  const after = Math.max(0, Math.min(sdef.max ?? 99, raw));
  run.states[pid][id] = after;
  if (after !== before) logFn?.(run, ctx, "state", { pid, state: id, name: sdef.name, before, after, text: levelText(sdef, after) }, source, sdef.visibility === "gm" ? "gm" : sdef.visibility === "party" ? "public" : "gm", audienceFor(sdef, pid));
  return { before, after };
}

/** Automatic Bane Dice a PC's states put on a check for this action (not on saves). */
export function stateBanes(run, pid, action) {
  let n = 0; const used = [];
  for (const s of stateDefs(run.def)) {
    const b = s.bane; if (!b) continue;
    const v = stateValue(run, pid, s.id);
    if (v < (b.at ?? 1)) continue;
    if (b.tags?.length && !(action?.tags ?? []).some(t => b.tags.includes(t))) continue;
    if (b.oncePerRound && run.stateBaneUsed?.[`${pid}:${s.id}`] === run.round) continue;
    n += Number(b.count ?? 1); used.push(s.id);
  }
  return { count: n, used };
}

export function markStateBanesUsed(run, pid, used) {
  run.stateBaneUsed ??= {};
  for (const id of used) if (findState(run.def, id)?.bane?.oncePerRound) run.stateBaneUsed[`${pid}:${id}`] = run.round;
}

/** Criteria atoms for states. extra.pid is the acting PC for selfState. */
export function evalStateAtom(c, run, extra) {
  if (c.selfState) return extra?.pid ? compare(stateValue(run, extra.pid, c.selfState), c.op ?? ">=", c.value ?? 1) : false;
  if (c.anyState) return run.order.some(p => run.participants[p]?.eligible !== false && compare(stateValue(run, p, c.anyState), c.op ?? ">=", c.value ?? 1));
  return null;
}
