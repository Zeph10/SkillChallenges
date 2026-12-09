/**
 * Per-PC knowledge. Visibility is game state: each revealable fact has a key.
 *   action:<actionId>                       the action exists / its label
 *   approach:<actionId>:<approachId>        a hidden approach
 *   dc:<actionId>:<approachId>:<tier>       a numeric DC
 *   text:<textId>                           a clue
 *   occ:<occurrenceId>                      a queued consequence
 * Knowledge belongs to a PC, not a user, so one player with two PCs can hold different knowledge per character.
 */
import { findAction } from "./schema.js";

export const dcKey = (actionId, approachId, tier) => `dc:${actionId}:${approachId}:${tier}`;
export const approachRevealKey = (actionId, approachId) => `approach:${actionId}:${approachId}`;

export function publicByDefault(run, key) {
  const [kind, a, b, c] = key.split(":");
  const def = run.def;
  if (kind === "action") {
    const act = findAction(def, a);
    return !!act && !act.hidden;
  }
  if (kind === "approach") {
    const ap = findAction(def, a)?.approaches.find(x => x.id === b);
    return !!ap && !ap.hidden;
  }
  if (kind === "dc") {
    const act = findAction(def, a);
    const ap = act?.approaches.find(x => x.id === b);
    if (!ap) return false;
    const vis = ap.dcVisibility?.[c] ?? ap.dcVisibility ?? act.visibility?.dc ?? def.defaults.visibility.dc;
    return (typeof vis === "string" ? vis : "hidden") === "public";
  }
  if (kind === "text") return (def.texts.find(t => t.id === a)?.visibility ?? "hidden") === "public";
  if (kind === "occ") return run.occurrences[a]?.visibility === "public";
  return false;
}

export function knows(run, pid, key) {
  if (run.knowledge[pid]?.[key]) return true;
  if (run.partyKnowledge[key]) return true;
  return publicByDefault(run, key);
}

export function addKnowledge(run, ctx, pid, key, { source = "", from = null, via = null, silent = false } = {}) {
  run.knowledge[pid] ??= {};
  const existing = run.knowledge[pid][key];
  if (existing) {
    existing.provenance.push({ at: ctx.now(), source, from, via });
    return false;
  }
  run.knowledge[pid][key] = { at: ctx.now(), provenance: [{ at: ctx.now(), source, from, via }], silent };
  return true;
}

/** Everything a PC has learned beyond defaults, for recaps and the "share" picker. */
export function learned(run, pid) {
  const out = new Set(Object.keys(run.knowledge[pid] ?? {}));
  for (const k of Object.keys(run.partyKnowledge)) out.add(k);
  return [...out];
}
