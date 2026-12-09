/**
 * Aid rules.
 *  - Matching Aid: helper and lead are both proficient (multiplier >= 1, expertise counts) in the approach the
 *    lead actually rolls. Contributes the full d4 face.
 *  - Alternative Aid: lead is proficient in their approach; helper has proficiency (>= 1) or qualifying half
 *    proficiency (0.5) in a *different* approach on the same action's allowed list. Contributes ceil(d4/2).
 *  - Half proficiency never upgrades matching Aid. A flat numeric bonus never counts (the adapter reports only
 *    the system's proficiency multiplier).
 */
import { halfAid } from "./util.js";

export function approachKey(ap) {
  return `${ap.kind}:${ap.key}`;
}

/**
 * @param {object} p
 * @param {object} p.action        authored action
 * @param {object} p.leadApproach  approach the lead is rolling
 * @param {string} p.leadAbility
 * @param {object} p.helpApproach  approach the helper offers (must be on the action's list)
 * @param {function} p.prof        (pid, approach, ability) => multiplier
 * @param {string} p.leadPid
 * @param {string} p.helperPid
 * @param {boolean} p.helperKnowsApproach  hidden approaches must be known to the helper
 * @returns {{ok:boolean, kind?:"full"|"half", reason?:string}}
 */
export function aidEligibility({ action, leadApproach, leadAbility, helpApproach, prof, leadPid, helperPid, helperKnowsApproach = true }) {
  if (leadPid === helperPid) return { ok: false, reason: "A character cannot Aid their own check." };
  if (!helpApproach) return { ok: false, reason: "That proficiency is not one of this action's approaches." };
  const onList = action.approaches.some(a => approachKey(a) === approachKey(helpApproach));
  if (!onList) return { ok: false, reason: "That proficiency is not one of this action's approaches." };
  if (!helperKnowsApproach) return { ok: false, reason: "That proficiency is not one of this action's approaches." };
  const leadMult = prof(leadPid, leadApproach, leadAbility) ?? 0;
  if (leadMult < 1) return { ok: false, reason: "The lead must be proficient in the approach they roll to receive Aid." };
  const helperAbility = helpApproach.abilities?.[0] ?? leadAbility;
  const same = approachKey(helpApproach) === approachKey(leadApproach);
  // helper proficiency is evaluated with the best ability the approach permits (proficiency multiplier rarely depends on it)
  const helperMult = Math.max(...(helpApproach.abilities?.length ? helpApproach.abilities : [helperAbility]).map(ab => prof(helperPid, helpApproach, ab) ?? 0));
  if (same) {
    if (helperMult >= 1) return { ok: true, kind: "full" };
    return { ok: false, reason: "Matching Aid needs full proficiency in the lead's approach." };
  }
  if (helperMult >= 0.5) return { ok: true, kind: "half" };
  return { ok: false, reason: "You need proficiency in a listed approach to Aid." };
}

export function aidContribution(kind, face) {
  return kind === "half" ? halfAid(face) : face;
}

/** List every approach on the action that a helper could use, for the Aid picker. */
export function aidOptions({ action, leadApproach, leadAbility, prof, leadPid, helperPid, knows }) {
  const out = [];
  for (const ap of action.approaches) {
    if (ap.hidden && !knows(helperPid, ap)) continue; // never hint hidden approaches
    const r = aidEligibility({ action, leadApproach, leadAbility, helpApproach: ap, prof, leadPid, helperPid });
    out.push({ approach: ap, ...r });
  }
  return out;
}
