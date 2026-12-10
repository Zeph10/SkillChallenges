/**
 * Skill Challenges rules engine.
 *
 * A run is plain JSON. Every state change goes through `dispatch(run, command, ctx)`, which the single active GM
 * authority executes. The engine never touches Foundry; world changes are returned as operations for the adapter,
 * and the adapter reports back with `recordDelivery`.
 *
 * ctx = {
 *   idGen(prefix) -> string,
 *   now() -> number,
 *   d4() -> 1..4,                      challenge dice (authority side)
 *   rollFormula(formula) -> {total, faces},
 *   prof(pid, approach, ability) -> proficiency multiplier (0, 0.5, 1, 2),
 *   abilityMod(pid, ability) -> number,
 *   nativeAbility(approach) -> ability id,
 * }
 */
import { aidContribution, aidEligibility, approachKey } from "./aid.js";
import { evaluate } from "./criteria.js";
import { allActions, findAction, normalizeAction, normalizeConsequence, RUN_SCHEMA_VERSION } from "./schema.js";
import { contributionChangedTier, effectiveBands, tierForTotal, tierLabel } from "./tiers.js";
import { clone, EngineError, fail, isBlank, stableSort, sum, uniqueId } from "./util.js";
import { applyEffects } from "./effects.js";
import { closeRound, previewRoundClose, applyFallback, previewFallback, endEarly, previewEndEarly, chooseEnding, resolveRun } from "./roundclose.js";
import * as occ from "./occurrences.js";
import { knows, addKnowledge, dcKey, approachRevealKey } from "./knowledge.js";
import { initStates, changeState, stateBanes, markStateBanesUsed, findState } from "./states.js";

/* ------------------------------------------------------------------ */
/*  Run creation                                                       */
/* ------------------------------------------------------------------ */

/**
 * Start a fresh run from a template snapshot.
 * @param {object} template           normalized template (will be deep-cloned: edits never leak either way)
 * @param {object[]} participants     [{id, name, actorUuid, tokenUuids, owners:[userId]}]
 */
export function createRun(template, participants, ctx, { name, encounterLinks = {} } = {}) {
  const def = clone(template);
  const run = {
    schema: RUN_SCHEMA_VERSION,
    id: ctx.idGen("run"),
    name: name ?? def.name,
    templateId: def.id,
    templateName: def.name,
    def,
    status: "prepared",
    phase: def.phases.preparation.enabled && def.preparations.length ? "preparation" : "pre-round",
    round: 0,
    seq: 0,
    createdAt: ctx.now(),
    participants: {},
    order: [],
    actions: {},
    tracks: {},
    flags: { ...def.flags },
    resources: { ...def.resources },
    items: [],
    awards: [],
    checks: {},
    groups: {},
    proposals: {},
    costs: {},
    knowledge: {},
    partyKnowledge: {},
    shares: [],
    occurrences: {},
    triggerCounts: {},
    deadlineFired: {},
    pendingChoice: null,
    blocked: null,
    combat: { mode: def.defaults.combat ?? "pause", combatId: null, pausedByCombat: false },
    encounterLinks,
    usedResults: {},
    processed: {},
    log: [],
    stats: { assistsChangedTier: 0, obstaclesPassed: 0, threatsNeutralized: 0, boonsFound: 0 },
    ending: null,
    recap: null,
    undo: [],
    overrides: [],
    reminders: [],
    states: {}
  };
  for (const a of allActions(def)) run.actions[a.id] = freshActionState(a);
  for (const t of def.tracks) run.tracks[t.id] = t.start ?? 0;
  for (const p of participants) addParticipantState(run, p, { main: true, aid: true });
  if (run.phase === "preparation") for (const pid of run.order) Object.assign(run.participants[pid].allow, { prep: true, prepAid: true });
  log(run, ctx, "run.created", { participants: run.order.slice() }, { gmOnly: false });
  return run;
}

function freshActionState(a) {
  return {
    id: a.id,
    resolved: false,
    resolvedBy: null,
    stage: 0,
    stageOpensRound: 0,
    attempts: [],
    locks: {},
    unlocked: !a.startsLocked,
    expired: false,
    lastTier: null,
    exceptions: {}
  };
}

function addParticipantState(run, p, { main, aid }) {
  run.participants[p.id] = {
    id: p.id,
    name: p.name,
    actorUuid: p.actorUuid ?? null,
    tokenUuids: p.tokenUuids ?? [],
    owners: p.owners ?? [],
    eligible: true,
    condition: "active", // active | down | absent
    allow: { main, aid, prep: false, prepAid: false },
    readiness: "none", // none | waiting | passed
    joinedRound: run.round,
    spent: []
  };
  if (!run.order.includes(p.id)) run.order.push(p.id);
  run.knowledge[p.id] ??= {};
  initStates(run, p.id);
}

/* ------------------------------------------------------------------ */
/*  Logging, permissions                                               */
/* ------------------------------------------------------------------ */

export function log(run, ctx, type, data = {}, { gmOnly = true, audience = null } = {}) {
  run.seq += 1;
  run.log.push({ seq: run.seq, at: ctx.now(), type, data: clone(data), gmOnly, audience, round: run.round, phase: run.phase });
}

function requireGM(user) {
  if (!user?.isGM) fail("permission", "Only the GM can do that.");
}

export function canControl(run, user, pid) {
  if (user?.isGM) return true;
  const p = run.participants[pid];
  return !!p && p.owners.includes(user?.id);
}

function requireControl(run, user, pid) {
  if (!canControl(run, user, pid)) fail("permission", "You do not control that character.");
}

function requireLive(run) {
  if (run.status === "resolved" || run.status === "archived") fail("closed", "This challenge has been resolved.");
  if (run.status === "paused") fail("paused", "The challenge is paused.");
  if (run.status === "prepared") fail("not-started", "The challenge has not started.");
}

/* ------------------------------------------------------------------ */
/*  Availability                                                       */
/* ------------------------------------------------------------------ */

export function inWindow(action, round) {
  const r = action.rounds;
  if (r === "all" || r == null) return true;
  if (Array.isArray(r)) return r.includes(round);
  if (typeof r === "object") return round >= (r.from ?? 1) && round <= (r.to ?? Infinity);
  return Number(r) === round;
}

/** Why an action can or cannot be attempted right now (ignores who asks). */
export function actionAvailability(run, actionId) {
  const a = findAction(run.def, actionId);
  const st = run.actions[actionId];
  if (!a || !st) return { ok: false, reason: "Unknown action." };
  const prepPhase = run.phase === "preparation";
  if (a.category === "preparation") {
    if (!prepPhase) return { ok: false, reason: "Preparation is over." };
  } else {
    if (prepPhase || run.phase === "pre-round") return { ok: false, reason: "Actions open in round one." };
    if (!["actions", "consequences"].includes(run.phase)) return { ok: false, reason: "No actions are open." };
    if (!inWindow(a, run.round) && !(a.persistent && !st.resolved && run.round >= firstRound(a))) {
      return { ok: false, reason: "Not available this round." };
    }
    if (a.deadline != null && run.round > a.deadline && !a.persistent) return { ok: false, reason: "Its window has passed." };
  }
  if (st.resolved && !a.repeatable) return { ok: false, reason: "Already resolved." };
  if (st.expired) return { ok: false, reason: "No longer available." };
  if (!st.unlocked) return { ok: false, reason: "Not yet unlocked." };
  if (st.stageOpensRound > run.round) return { ok: false, reason: "The next stage opens next round." };
  if (a.when && !evaluate(a.when, run)) return { ok: false, reason: "Not available." };
  const lockKey = String(run.round);
  if (st.locks[lockKey]) return { ok: false, locked: true, reason: "Already attempted this round.", lockedBy: st.locks[lockKey] };
  return { ok: true };
}

function firstRound(a) {
  const r = a.rounds;
  if (Array.isArray(r)) return Math.min(...r);
  if (typeof r === "object" && r) return r.from ?? 1;
  if (r === "all" || r == null) return 1;
  return Number(r);
}

export function hasMain(run, pid) {
  const p = run.participants[pid];
  if (!p || !p.eligible || p.condition !== "active") return false;
  return run.phase === "preparation" ? p.allow.prep : p.allow.main;
}

export function hasAid(run, pid) {
  const p = run.participants[pid];
  if (!p || !p.eligible || p.condition !== "active") return false;
  return run.phase === "preparation" ? p.allow.prepAid : p.allow.aid;
}

function spendMain(run, pid, ref) {
  const p = run.participants[pid];
  if (run.phase === "preparation") p.allow.prep = false; else p.allow.main = false;
  p.readiness = "none";
  p.spent.push({ kind: run.phase === "preparation" ? "prep" : "main", round: run.round, ref });
}

function spendAid(run, pid, ref) {
  const p = run.participants[pid];
  if (run.phase === "preparation") p.allow.prepAid = false; else p.allow.aid = false;
  p.spent.push({ kind: run.phase === "preparation" ? "prepAid" : "aid", round: run.round, ref });
}

/** Approaches visible/usable by a participant (hidden ones need knowledge or a GM exception). */
export function usableApproaches(run, action, pid) {
  return action.approaches.filter(ap => !ap.hidden || knows(run, pid, approachRevealKey(action.id, ap.id))
    || run.actions[action.id]?.exceptions?.[`${pid}:${ap.id}`]);
}

export function preselectAbility(run, ctx, pid, ap) {
  const legal = ap.abilities?.length ? ap.abilities : [ctx.nativeAbility(ap)];
  const native = ctx.nativeAbility(ap);
  let best = null, bestMod = -Infinity;
  for (const ab of legal) {
    const m = ctx.abilityMod(pid, ab);
    if (m > bestMod || (m === bestMod && ab === native)) { best = ab; bestMod = m; }
  }
  return best;
}

/* ------------------------------------------------------------------ */
/*  Pools                                                              */
/* ------------------------------------------------------------------ */

export function awardRemaining(run, award) {
  return award.count - award.spent;
}

function reservedOn(run, awardId, exceptCheck = null) {
  let n = 0;
  for (const c of Object.values(run.checks)) {
    if (c.id === exceptCheck) continue;
    if (!["declared", "contested", "frozen", "rolled", "held"].includes(c.status)) continue;
    for (const d of [...c.benefits, ...c.banes]) if (d.awardId === awardId && d.status === "reserved") n += d.count;
  }
  return n;
}

export function availableOf(run, award) {
  return awardRemaining(run, award) - reservedOn(run, award.id);
}

function eligibleForRoll(award, check, action) {
  const kind = check.type === "save" ? "save" : "check";
  if (award.eligible && award.eligible[kind] === false) return false;
  if (award.scope?.actionId && award.scope.actionId !== check.actionId) return false;
  if (award.scope?.approach && award.scope.approach !== check.approachId) return false;
  return true;
}

/* ------------------------------------------------------------------ */
/*  Dispatcher                                                         */
/* ------------------------------------------------------------------ */

const HANDLERS = {};

/**
 * Execute one command. Idempotent per requestId: replays return the stored result.
 * Returns { ok, result, error, events }.
 */
export function dispatch(run, cmd, ctx) {
  const rid = cmd.requestId;
  if (rid && run.processed[rid]) return { ...run.processed[rid], replay: true };
  const handler = HANDLERS[cmd.type];
  if (!handler) return { ok: false, error: { code: "unknown-command", message: `Unknown command ${cmd.type}` } };
  const before = clone(run);
  const events = [];
  try {
    const result = handler(run, cmd, ctx, events) ?? {};
    const out = { ok: true, result, events };
    if (rid) rememberRequest(run, rid, { ok: true, result });
    if (!cmd.noUndo && !NO_UNDO.has(cmd.type)) pushUndo(run, before, cmd);
    return out;
  } catch (err) {
    if (!(err instanceof EngineError)) throw err;
    // restore: commands are atomic (skip when nothing changed, which keeps object references stable)
    if (JSON.stringify(run) !== JSON.stringify(before)) {
      for (const k of Object.keys(run)) delete run[k];
      Object.assign(run, before);
    }
    const res = { ok: false, error: { code: err.code, message: err.message, details: err.details } };
    // rejections are not cached: a late declaration rejected now must stay rejected, which the state guarantees anyway
    return res;
  }
}

const NO_UNDO = new Set(["previewRoundClose", "previewFallback", "previewEndEarly", "undoPreview", "undo", "partyRestPreview"]);

function rememberRequest(run, rid, value) {
  run.processed[rid] = value;
  const keys = Object.keys(run.processed);
  if (keys.length > 500) for (const k of keys.slice(0, keys.length - 500)) delete run.processed[k];
}

function pushUndo(run, before, cmd) {
  // store a compact snapshot without its own undo stack
  const snap = clone(before);
  snap.undo = [];
  snap.log = [];
  run.undo.push({ seq: before.seq, type: cmd.type, at: run.seq, snapshot: snap });
  if (run.undo.length > 40) run.undo.shift();
}

export function on(type, fn) { HANDLERS[type] = fn; }

/* ------------------------------------------------------------------ */
/*  Lifecycle                                                          */
/* ------------------------------------------------------------------ */

on("start", (run, cmd, ctx) => {
  requireGM(cmd.user);
  if (run.status !== "prepared") fail("state", "Already started.");
  run.status = "active";
  if (run.phase === "pre-round") enterRound(run, ctx, 1);
  log(run, ctx, "run.started", {}, { gmOnly: false });
});

on("pause", (run, cmd, ctx) => {
  requireGM(cmd.user);
  if (run.status !== "active") fail("state", "Not active.");
  run.status = "paused";
  log(run, ctx, "run.paused", { reason: cmd.reason ?? "" }, { gmOnly: false });
});

on("resume", (run, cmd, ctx) => {
  requireGM(cmd.user);
  if (run.status !== "paused") fail("state", "Not paused.");
  run.status = "active";
  run.combat.pausedByCombat = false;
  log(run, ctx, "run.resumed", {}, { gmOnly: false });
});

on("archive", (run, cmd, ctx) => {
  requireGM(cmd.user);
  if (run.status !== "resolved") fail("state", "Resolve the challenge before archiving.");
  run.status = "archived";
  log(run, ctx, "run.archived", {});
});

on("combatStarted", (run, cmd, ctx) => {
  requireGM(cmd.user);
  run.combat.combatId = cmd.combatId;
  if (run.status === "active" && run.combat.mode === "pause") {
    run.status = "paused";
    run.combat.pausedByCombat = true;
    log(run, ctx, "run.pausedForCombat", { combatId: cmd.combatId }, { gmOnly: false });
  }
});

on("setCombatMode", (run, cmd, ctx) => {
  requireGM(cmd.user);
  run.combat.mode = cmd.mode === "alongside" ? "alongside" : "pause";
  log(run, ctx, "run.combatMode", { mode: run.combat.mode });
});

/** Leave preparation and open round one. Aid refreshes exactly once for this transition. */
on("beginRounds", (run, cmd, ctx) => {
  requireGM(cmd.user);
  requireLive(run);
  if (run.phase !== "preparation") fail("state", "Preparation is not open.");
  const open = Object.values(run.checks).filter(c => c.round === 0 && ["declared", "contested", "frozen", "rolled", "held"].includes(c.status));
  if (open.length) fail("pending", "Resolve or cancel pending preparation checks first.", { checks: open.map(c => c.id) });
  enterRound(run, ctx, 1);
});

export function enterRound(run, ctx, n) {
  if (run.aidRefreshedFor === n) return; // exactly once per transition
  run.round = n;
  run.phase = "actions";
  run.aidRefreshedFor = n;
  for (const pid of run.order) {
    const p = run.participants[pid];
    p.allow.prep = false;
    p.allow.prepAid = false;
    p.allow.main = p.eligible && p.condition === "active";
    p.allow.aid = p.eligible && p.condition === "active";
    p.readiness = "none";
  }
  log(run, ctx, "round.opened", { round: n }, { gmOnly: false });
  for (const op of run.def.openings ?? []) {
    const rounds = op.rounds ?? (op.round != null ? [op.round] : []);
    if (rounds !== "all" && !rounds.includes(n)) continue;
    const pick = op.targets === "chosen" ? Math.max(1, Number(op.count ?? 1)) : null;
    occ.queue(run, ctx, op.consequence, { source: { kind: "opening", round: n }, targets: pick ? [] : op.targets, key: `opening|${op.consequence}|r${n}`, awaitTargets: pick, pickLabel: op.label ?? null });
  }
}

on("openConsequences", (run, cmd, ctx) => {
  requireGM(cmd.user);
  requireLive(run);
  if (run.phase !== "actions") fail("state", "Consequences open from the action phase.");
  run.phase = "consequences";
  log(run, ctx, "phase.consequences", { round: run.round }, { gmOnly: false });
});

on("returnToActions", (run, cmd, ctx) => {
  requireGM(cmd.user);
  requireLive(run);
  if (run.phase !== "consequences") fail("state", "Not in consequences.");
  run.phase = "actions";
  log(run, ctx, "phase.actions", { round: run.round }, { gmOnly: false });
});

/* ------------------------------------------------------------------ */
/*  Readiness                                                          */
/* ------------------------------------------------------------------ */

on("pass", (run, cmd, ctx) => {
  requireControl(run, cmd.user, cmd.pid);
  requireLive(run);
  const p = run.participants[cmd.pid];
  p.readiness = "passed";
  log(run, ctx, "pc.pass", { pid: cmd.pid, byGM: !!cmd.user.isGM, reason: cmd.reason ?? null }, { gmOnly: false });
});

on("wait", (run, cmd, ctx) => {
  requireControl(run, cmd.user, cmd.pid);
  requireLive(run);
  run.participants[cmd.pid].readiness = "waiting";
  log(run, ctx, "pc.wait", { pid: cmd.pid }, { gmOnly: false });
});

on("clearReadiness", (run, cmd, ctx) => {
  requireControl(run, cmd.user, cmd.pid);
  run.participants[cmd.pid].readiness = "none";
});

/* ------------------------------------------------------------------ */
/*  Declaring a check                                                  */
/* ------------------------------------------------------------------ */

function openChecksFor(run, actionId) {
  return Object.values(run.checks).filter(c => c.actionId === actionId && c.round === run.round
    && c.type !== "save" && ["declared", "contested"].includes(c.status));
}

function activeCheckFor(run, pid) {
  return Object.values(run.checks).find(c => c.pid === pid && c.type !== "save"
    && ["declared", "contested", "frozen", "rolled", "held"].includes(c.status));
}

on("declare", (run, cmd, ctx, events) => {
  requireControl(run, cmd.user, cmd.pid);
  requireLive(run);
  const action = findAction(run.def, cmd.actionId);
  if (!action) fail("unknown", "Unknown action.");
  if (!cmd.user.isGM && action.hidden && !knows(run, cmd.pid, `action:${action.id}`)) fail("unknown", "Unknown action.");
  if (action.group) fail("group", "This is a group action; start it as a group.");
  const avail = actionAvailability(run, action.id);
  const st = run.actions[action.id];
  if (!avail.ok && avail.locked) {
    const prior = run.checks[avail.lockedBy];
    return { rejected: true, reason: "This action was already attempted this round.", recorded: prior ? publicResultOf(run, prior) : null };
  }
  if (!avail.ok) fail("unavailable", avail.reason);
  if (!hasMain(run, cmd.pid)) fail("no-action", "That character has no action available.");
  if (action.who && !evaluate(action.who, run, { pid: cmd.pid })) fail("unavailable", "Not available to this character right now.");
  if (activeCheckFor(run, cmd.pid)) fail("busy", "That character already has a pending check.");
  // exception for a GM-approved retry is keyed on the participant
  const ap = resolveApproach(run, action, cmd.pid, cmd.approachId, cmd.user);
  const ability = cmd.ability ?? preselectAbility(run, ctx, cmd.pid, ap);
  validateAbility(ap, ability, ctx);
  validateProficiencyRequirement(run, ctx, action, ap, cmd.pid, ability);
  const check = newCheck(run, ctx, { type: action.category === "preparation" ? "prep" : "lead", action, pid: cmd.pid, ap, ability, user: cmd.user });
  if (cmd.beneficiary) {
    if (!run.participants[cmd.beneficiary]) fail("unknown", "Unknown beneficiary.");
    check.beneficiary = cmd.beneficiary;
  }
  if (cmd.via) check.via = String(cmd.via).slice(0, 80); // familiar, summon or sidekick contributing through this PC
  const rivals = openChecksFor(run, action.id).filter(c => c.id !== check.id);
  if (rivals.length) {
    for (const r of [check, ...rivals]) r.status = "contested";
    run.checks[check.id] = check;
    events.push({ kind: "contest", gm: true, pids: [check.pid, ...rivals.map(r => r.pid)], actionId: action.id });
    log(run, ctx, "check.contested", { actionId: action.id, checks: [check.id, ...rivals.map(r => r.id)] }, { gmOnly: false, audience: auditFor(run, check) });
    return { checkId: check.id, contested: true };
  }
  run.checks[check.id] = check;
  log(run, ctx, "check.declared", { checkId: check.id, pid: cmd.pid, actionId: action.id, approachId: ap.id, ability }, { gmOnly: false, audience: auditFor(run, check) });
  return { checkId: check.id };
});

function auditFor(run, check) {
  return check.visibility === "public" ? null : { pids: [check.pid, ...(check.invited ?? [])], gm: true };
}

function resolveApproach(run, action, pid, approachId, user) {
  const ap = action.approaches.find(a => a.id === approachId);
  if (!ap) fail("approach", "Choose one of this action's approaches.");
  if (!user?.isGM && !usableApproaches(run, action, pid).includes(ap)) fail("approach", "Choose one of this action's approaches.");
  return ap;
}

function validateAbility(ap, ability, ctx) {
  const legal = ap.abilities?.length ? ap.abilities : [ctx.nativeAbility(ap)];
  if (!legal.includes(ability)) fail("ability", `That ability is not permitted for this approach.`);
}

function validateProficiencyRequirement(run, ctx, action, ap, pid, ability) {
  const req = ap.requireProficiency ?? action.requireProficiency ?? run.def.defaults.requireProficiency;
  if (req && (ctx.prof(pid, ap, ability) ?? 0) < 1) fail("proficiency", "This approach requires proficiency.");
}

function newCheck(run, ctx, { type, action, pid, ap, ability, user, groupId = null }) {
  return {
    id: ctx.idGen("chk"),
    type,
    actionId: action.id,
    pid,
    approachId: ap.id,
    ability,
    round: run.round,
    phase: run.phase,
    status: "declared",
    visibility: action.rollVisibility ?? run.def.defaults.rollVisibility ?? "public",
    aid: [],
    benefits: [],
    banes: [],
    advantage: null,
    needsReconfirm: false,
    notices: [],
    frozen: null,
    result: null,
    groupId,
    createdBy: user?.id ?? null,
    pinned: null,
    stateBanes: type === "save" ? null : stateBanes(run, pid, action)
  };
}

/** Lead (or GM) changes approach/ability before Roll; Aid eligibility is rechecked and helpers notified. */
on("changeDeclaration", (run, cmd, ctx, events) => {
  const check = getCheck(run, cmd.checkId);
  requireControl(run, cmd.user, check.pid);
  if (!["declared", "contested"].includes(check.status)) fail("frozen", "The roll has already been made.");
  const action = findAction(run.def, check.actionId);
  const ap = cmd.approachId ? resolveApproach(run, action, check.pid, cmd.approachId, cmd.user) : action.approaches.find(a => a.id === check.approachId);
  const ability = cmd.ability ?? (cmd.approachId && cmd.approachId !== check.approachId ? preselectAbility(run, ctx, check.pid, ap) : check.ability);
  validateAbility(ap, ability, ctx);
  validateProficiencyRequirement(run, ctx, action, ap, check.pid, ability);
  check.approachId = ap.id;
  check.ability = ability;
  check.needsReconfirm = false;
  // recheck every Aid reservation against the approach actually being rolled
  for (const a of check.aid.filter(x => x.status === "reserved")) {
    const hAp = action.approaches.find(x => x.id === a.approachId);
    const r = aidEligibility({ action, leadApproach: ap, leadAbility: ability, helpApproach: hAp, prof: ctx.prof, leadPid: check.pid, helperPid: a.pid });
    if (!r.ok) {
      a.status = "released";
      a.releaseReason = r.reason;
      events.push({ kind: "aidReleased", pids: [a.pid], gm: true, checkId: check.id, reason: r.reason });
    } else if (r.kind !== a.kind) {
      a.kind = r.kind;
      events.push({ kind: "aidChanged", pids: [a.pid], gm: true, checkId: check.id, aidKind: r.kind });
    }
  }
  log(run, ctx, "check.changed", { checkId: check.id, approachId: ap.id, ability }, { gmOnly: false, audience: auditFor(run, check) });
});

on("reconfirm", (run, cmd, ctx) => {
  const check = getCheck(run, cmd.checkId);
  requireControl(run, cmd.user, check.pid);
  check.needsReconfirm = false;
  check.notices = check.notices.map(n => ({ ...n, acknowledged: true }));
  log(run, ctx, "check.reconfirmed", { checkId: check.id }, { gmOnly: false, audience: auditFor(run, check) });
});

on("cancelCheck", (run, cmd, ctx, events) => {
  const check = getCheck(run, cmd.checkId);
  requireControl(run, cmd.user, check.pid);
  if (check.result) fail("has-result", "A result exists; use the correction workflow.");
  releaseCheck(run, check, "cancelled");
  log(run, ctx, "check.cancelled", { checkId: check.id, reason: cmd.reason ?? null }, { gmOnly: false, audience: auditFor(run, check) });
  events.push({ kind: "checkCancelled", gm: true, pids: [check.pid, ...check.aid.map(a => a.pid)], checkId: check.id });
});

/** Native dialog closed without a result: back to declared, reservations kept for a fresh Roll. */
on("rollAborted", (run, cmd, ctx) => {
  const check = getCheck(run, cmd.checkId);
  requireControl(run, cmd.user, check.pid);
  if (check.status !== "frozen" || check.result) fail("state", "Nothing to abort.");
  check.status = "declared";
  check.frozen = null;
  log(run, ctx, "check.rollAborted", { checkId: check.id }, { gmOnly: false, audience: auditFor(run, check) });
});

function releaseCheck(run, check, status) {
  check.status = status;
  for (const a of check.aid) if (a.status === "reserved") a.status = "released";
  for (const d of [...check.benefits, ...check.banes]) if (d.status === "reserved" || d.status === "held") d.status = "released";
  if (check.advantage) check.advantage.status = "released";
}

export function getCheck(run, id) {
  const c = run.checks[id];
  if (!c) fail("unknown", "Unknown check.");
  return c;
}

/* ------------------------------------------------------------------ */
/*  GM rulings on contested claims                                     */
/* ------------------------------------------------------------------ */

on("resolveContest", (run, cmd, ctx, events) => {
  requireGM(cmd.user);
  const winner = getCheck(run, cmd.checkId);
  if (winner.status !== "contested") fail("state", "That claim is not contested.");
  const rivals = Object.values(run.checks).filter(c => c.actionId === winner.actionId && c.round === winner.round && c.status === "contested" && c.id !== winner.id);
  winner.status = "declared";
  for (const r of rivals) {
    releaseCheck(run, r, "superseded");
    r.supersededBy = winner.id;
  }
  log(run, ctx, "check.contestResolved", { winner: winner.id, released: rivals.map(r => r.id), reason: cmd.reason ?? "" }, { gmOnly: false });
  events.push({ kind: "contestRuling", gm: true, pids: [winner.pid, ...rivals.map(r => r.pid)], winner: winner.pid });
});

/** A claimant disconnected: GM keeps the claim, rolls for them (GM controls any pid) or releases it. */
on("releaseClaim", (run, cmd, ctx) => {
  requireGM(cmd.user);
  const check = getCheck(run, cmd.checkId);
  if (check.result) fail("has-result", "A result exists.");
  releaseCheck(run, check, "released");
  log(run, ctx, "check.released", { checkId: check.id, reason: cmd.reason ?? "" }, { gmOnly: false, audience: auditFor(run, check) });
});

/* ------------------------------------------------------------------ */
/*  Aid                                                                */
/* ------------------------------------------------------------------ */

on("offerAid", (run, cmd, ctx, events) => {
  requireControl(run, cmd.user, cmd.pid);
  requireLive(run);
  const check = getCheck(run, cmd.checkId);
  if (check.type === "save") fail("aid", "A plain save cannot receive proficiency Aid.");
  if (!["declared", "contested"].includes(check.status)) fail("late", "Too late: the roll has been made.");
  if (!canSee(run, cmd.pid, check)) fail("unknown", "Unknown check.");
  if (check.aid.some(a => a.pid === cmd.pid && a.status === "reserved")) fail("dup", "Already helping this check.");
  if (!hasAid(run, cmd.pid)) fail("no-aid", "Aid already used this round.");
  if (reservedAidElsewhere(run, cmd.pid, check.id)) fail("no-aid", "Already offering Aid on another check.");
  if (check.groupId) {
    const g = run.groups[check.groupId];
    if (g.roster.includes(cmd.pid) && !g.excused.includes(cmd.pid)) fail("aid", "Participants in a group action cannot Aid each other on it.");
  }
  const action = findAction(run.def, check.actionId);
  const leadAp = action.approaches.find(a => a.id === check.approachId);
  const helpAp = action.approaches.find(a => a.id === cmd.approachId);
  const helperKnows = !helpAp?.hidden || cmd.user.isGM || knows(run, cmd.pid, approachRevealKey(action.id, helpAp.id));
  const r = aidEligibility({ action, leadApproach: leadAp, leadAbility: check.ability, helpApproach: helpAp, prof: ctx.prof, leadPid: check.pid, helperPid: cmd.pid, helperKnowsApproach: helperKnows });
  if (!r.ok) fail("aid", r.reason);
  const cap = capFor(run, action, "aidCap");
  const reserved = check.aid.filter(a => a.status === "reserved").length;
  if (cap !== null && reserved >= cap) fail("cap", `Aid is capped at ${cap} on this check.`);
  check.aid.push({ pid: cmd.pid, approachId: helpAp.id, kind: r.kind, status: "reserved", via: cmd.via ?? null, face: null, contribution: null, vetoed: false });
  log(run, ctx, "aid.offered", { checkId: check.id, pid: cmd.pid, kind: r.kind }, { gmOnly: false, audience: auditFor(run, check) });
  events.push({ kind: "aidOffered", gm: true, pids: [check.pid], checkId: check.id });
  return { kind: r.kind };
});

function reservedAidElsewhere(run, pid, exceptId) {
  return Object.values(run.checks).some(c => c.id !== exceptId && ["declared", "contested", "frozen", "rolled", "held"].includes(c.status)
    && c.aid.some(a => a.pid === pid && a.status === "reserved"));
}

on("withdrawAid", (run, cmd, ctx) => {
  requireControl(run, cmd.user, cmd.pid);
  const check = getCheck(run, cmd.checkId);
  if (!["declared", "contested"].includes(check.status)) fail("late", "Too late: the roll has been made.");
  const a = check.aid.find(x => x.pid === cmd.pid && x.status === "reserved");
  if (!a) fail("none", "No Aid to withdraw.");
  a.status = "released";
  log(run, ctx, "aid.withdrawn", { checkId: check.id, pid: cmd.pid }, { gmOnly: false, audience: auditFor(run, check) });
});

/** GM rules that help is infeasible (distance, missing equipment). */
on("vetoAid", (run, cmd, ctx) => {
  requireGM(cmd.user);
  const check = getCheck(run, cmd.checkId);
  const a = check.aid.find(x => x.pid === cmd.pid && x.status === "reserved");
  if (!a) fail("none", "No Aid from that character.");
  a.status = "released";
  a.vetoed = true;
  a.releaseReason = cmd.reason ?? "The GM ruled the help infeasible.";
  log(run, ctx, "aid.vetoed", { checkId: check.id, pid: cmd.pid, reason: a.releaseReason }, { gmOnly: false, audience: auditFor(run, check) });
});

function capFor(run, action, key) {
  const v = action?.dice?.[key] ?? run.def.defaults.dice[key];
  return isBlank(v) ? null : Number(v);
}

export function canSee(run, pid, check) {
  if (check.visibility === "public") return true;
  return check.pid === pid || (check.invited ?? []).includes(pid);
}

/** Private and blind checks: the lead invites specific PCs into the audience so they can Aid. */
on("inviteToCheck", (run, cmd, ctx, events) => {
  const check = getCheck(run, cmd.checkId);
  requireControl(run, cmd.user, check.pid);
  if (!["declared", "contested"].includes(check.status)) fail("late", "Too late: the roll has been made.");
  check.invited = [...new Set([...(check.invited ?? []), ...cmd.pids.filter(p => run.participants[p] && p !== check.pid)])];
  log(run, ctx, "check.invited", { checkId: check.id, pids: check.invited }, { gmOnly: false, audience: { pids: [check.pid, ...check.invited], gm: true } });
  events.push({ kind: "invited", gm: true, pids: check.invited, checkId: check.id });
});

/* ------------------------------------------------------------------ */
/*  Benefit / Bane dice and advantage                                  */
/* ------------------------------------------------------------------ */

on("requestBenefit", (run, cmd, ctx, events) => {
  const check = getCheck(run, cmd.checkId);
  requireControl(run, cmd.user, check.pid);
  if (!["declared", "contested"].includes(check.status) && !(check.type === "save" && check.status === "declared")) fail("late", "Too late: the roll has been made.");
  const award = run.awards.find(a => a.id === cmd.awardId);
  if (!award || award.kind !== "benefit" || award.status !== "active") fail("unknown", "That die is not available.");
  if (award.owner !== check.pid && award.owner !== "party") fail("owner", "That die belongs to someone else.");
  const action = findAction(run.def, check.actionId);
  if (!eligibleForRoll(award, check, action)) fail("ineligible", "That die cannot be used on this roll.");
  const count = Math.max(1, Number(cmd.count ?? 1));
  const cap = capFor(run, action, "benefitCap");
  const already = sum(check.benefits.filter(d => ["reserved", "held"].includes(d.status)).map(d => d.count));
  if (cap !== null && already + count > cap) fail("cap", `Benefit Dice are capped at ${cap} on this check.`);
  const free = availableOf(run, award);
  if (award.owner === "party" && free < count) {
    // competing requests for the final party die(s): hold both for the GM
    const competing = Object.values(run.checks).filter(c => c.id !== check.id && c.benefits.some(d => d.awardId === award.id && d.status === "reserved") && ["declared", "contested"].includes(c.status));
    if (!competing.length) fail("empty", "The party pool is empty.");
    const entry = { awardId: award.id, count, status: "held", faces: [], pool: "party" };
    check.benefits.push(entry);
    for (const c of competing) for (const d of c.benefits) if (d.awardId === award.id && d.status === "reserved") d.status = "held";
    run.pendingPoolConflict = { awardId: award.id, checks: [check.id, ...competing.map(c => c.id)] };
    log(run, ctx, "pool.conflict", { awardId: award.id, checks: run.pendingPoolConflict.checks }, { gmOnly: false });
    events.push({ kind: "poolConflict", gm: true, checks: run.pendingPoolConflict.checks });
    return { held: true };
  }
  if (free < count) fail("empty", "Not enough dice left.");
  check.benefits.push({ awardId: award.id, count, status: "reserved", faces: [], pool: award.owner === "party" ? "party" : "personal" });
  log(run, ctx, "benefit.reserved", { checkId: check.id, awardId: award.id, count }, { gmOnly: false, audience: auditFor(run, check) });
  return {};
});

on("allocatePoolDie", (run, cmd, ctx, events) => {
  requireGM(cmd.user);
  const conflict = run.pendingPoolConflict;
  if (!conflict) fail("none", "No pool conflict.");
  const award = run.awards.find(a => a.id === conflict.awardId);
  for (const cid of conflict.checks) {
    const c = run.checks[cid];
    for (const d of c.benefits.filter(x => x.awardId === award.id && x.status === "held")) {
      d.status = cid === cmd.checkId ? "reserved" : "released";
      if (cid !== cmd.checkId) d.releaseReason = "The GM awarded the die to another check.";
    }
  }
  if (availableOf(run, award) < 0) fail("empty", "Not enough dice for that allocation.");
  run.pendingPoolConflict = null;
  log(run, ctx, "pool.allocated", { awardId: award.id, to: cmd.checkId }, { gmOnly: false });
  events.push({ kind: "poolAllocated", gm: true, checks: conflict.checks });
});

on("releaseBenefit", (run, cmd, ctx) => {
  const check = getCheck(run, cmd.checkId);
  requireControl(run, cmd.user, check.pid);
  if (!["declared", "contested"].includes(check.status)) fail("late", "Too late: the roll has been made.");
  const d = check.benefits.find(x => x.awardId === cmd.awardId && ["reserved", "held"].includes(x.status));
  if (!d) fail("none", "Nothing reserved.");
  d.status = "released";
});

on("addBane", (run, cmd, ctx) => {
  requireGM(cmd.user);
  const check = getCheck(run, cmd.checkId);
  if (!["declared", "contested"].includes(check.status)) fail("late", "Too late: the roll has been made.");
  const award = run.awards.find(a => a.id === cmd.awardId);
  if (!award || award.kind !== "bane" || award.status !== "active") fail("unknown", "That Bane is not available.");
  if (award.owner !== "gm" && award.owner !== check.pid) fail("owner", "That personal Bane applies only to its own character.");
  const action = findAction(run.def, check.actionId);
  if (!eligibleForRoll(award, check, action)) fail("ineligible", "That Bane cannot be used on this roll.");
  const count = Math.max(1, Number(cmd.count ?? 1));
  const cap = capFor(run, action, "baneCap");
  const already = sum(check.banes.filter(d => d.status === "reserved").map(d => d.count));
  if (cap !== null && already + count > cap) fail("cap", `Bane Dice are capped at ${cap} on this check.`);
  if (availableOf(run, award) < count) fail("empty", "Not enough Bane Dice.");
  check.banes.push({ awardId: award.id, count, status: "reserved", faces: [], pool: award.owner === "gm" ? "gm" : "personal" });
  log(run, ctx, "bane.reserved", { checkId: check.id, awardId: award.id, count }, { gmOnly: false, audience: auditFor(run, check) });
});

on("removeBane", (run, cmd, ctx) => {
  requireGM(cmd.user);
  const check = getCheck(run, cmd.checkId);
  if (!["declared", "contested"].includes(check.status)) fail("late", "Too late: the roll has been made.");
  const d = check.banes.find(x => x.awardId === cmd.awardId && x.status === "reserved");
  if (!d) fail("none", "Nothing reserved.");
  d.status = "released";
});

/** Elect (or decline) to spend a qualifying preparation advantage before the roll. */
on("electAdvantage", (run, cmd, ctx) => {
  const check = getCheck(run, cmd.checkId);
  requireControl(run, cmd.user, check.pid);
  if (!["declared", "contested"].includes(check.status)) fail("late", "Too late: the roll has been made.");
  if (!cmd.awardId) { check.advantage = null; return; }
  const award = run.awards.find(a => a.id === cmd.awardId && a.kind === "advantage" && a.status === "active");
  if (!award) fail("unknown", "That advantage is not available.");
  if (award.owner !== check.pid && award.owner !== "party") fail("owner", "That advantage belongs to someone else.");
  if (!eligibleForRoll(award, check)) fail("ineligible", "That advantage does not apply to this roll.");
  check.advantage = { awardId: award.id, status: "reserved" };
});

/** GM awards dice or advantage directly (also used by effects). */
on("grantAward", (run, cmd, ctx) => {
  requireGM(cmd.user);
  const a = grant(run, ctx, cmd.award, { source: cmd.award.source ?? "GM award" });
  return { awardId: a.id };
});

export function grant(run, ctx, spec, { source }) {
  const award = {
    id: ctx.idGen("awd"),
    kind: spec.kind,                 // benefit | bane | advantage
    owner: spec.owner,               // pid | "party" | "gm"
    count: Number(spec.count ?? 1),
    spent: 0,
    source,
    sourceVisibility: spec.sourceVisibility ?? "public",
    carryForward: !!spec.carryForward,
    eligible: spec.eligible ?? (spec.kind === "advantage" ? { check: true, save: false } : { ...run.def.defaults.dice.eligible }),
    scope: spec.scope ?? null,
    expiry: spec.expiry ?? (spec.carryForward ? "longRest" : run.def.defaults.dice.expiry),
    status: "active",
    round: run.round
  };
  run.awards.push(award);
  log(run, ctx, "award.granted", { awardId: award.id, kind: award.kind, owner: award.owner, count: award.count, source }, {
    gmOnly: award.owner === "gm" || award.sourceVisibility === "gm",
    audience: award.owner !== "party" && award.owner !== "gm" ? { pids: [award.owner], gm: true } : null
  });
  return award;
}

/* ------------------------------------------------------------------ */
/*  Roll: freeze declarations                                          */
/* ------------------------------------------------------------------ */

on("roll", (run, cmd, ctx, events) => {
  const check = getCheck(run, cmd.checkId);
  requireControl(run, cmd.user, check.pid);
  if (check.type !== "save") requireLive(run);
  if (check.status === "contested") fail("contested", "The GM must settle who leads this action first.");
  if (check.status !== "declared") fail("state", "This check cannot be rolled now.");
  if (check.needsReconfirm) fail("reconfirm", "The GM changed this check. Review and confirm it before rolling.");
  if (check.benefits.some(d => d.status === "held")) fail("pool", "Waiting for the GM to allocate the last party die.");
  const action = check.type === "save" ? null : findAction(run.def, check.actionId);
  if (check.type !== "save") {
    const avail = actionAvailability(run, action.id);
    if (!avail.ok && !(check.type === "group-member")) fail("unavailable", avail.reason);
    if (check.type === "group-member") {
      const g = run.groups[check.groupId];
      if (g.completed.includes(check.pid)) fail("dup", "Already rolled for this group action.");
    }
    if (!hasMain(run, check.pid)) fail("no-action", "No action available.");
  }
  // revalidate limits atomically
  const ap = action ? action.approaches.find(a => a.id === check.approachId) : null;
  for (const a of action ? check.aid.filter(x => x.status === "reserved") : []) {
    const hAp = action.approaches.find(x => x.id === a.approachId);
    const r = aidEligibility({ action, leadApproach: ap, leadAbility: check.ability, helpApproach: hAp, prof: ctx.prof, leadPid: check.pid, helperPid: a.pid });
    if (!r.ok || !hasAid(run, a.pid)) { a.status = "released"; a.releaseReason = r.reason ?? "Aid no longer available."; }
    else a.kind = r.kind;
  }
  for (const d of [...check.benefits, ...check.banes].filter(x => x.status === "reserved")) {
    const award = run.awards.find(w => w.id === d.awardId);
    if (!award || award.status !== "active" || availableOf(run, award) < 0) { d.status = "released"; d.releaseReason = "No longer available."; }
  }
  const bands = check.type === "save" ? null : effectiveBands(run.def, action, ap);
  if (bands && bands.errors.length) fail("bands", bands.errors.join(" "));
  check.status = "frozen";
  check.frozen = {
    at: ctx.now(),
    approachId: check.approachId,
    ability: check.ability,
    bands: bands?.bands ?? null,
    saveDC: check.saveDC ?? null,
    aid: check.aid.filter(a => a.status === "reserved").map(a => ({ pid: a.pid, kind: a.kind })),
    benefits: check.benefits.filter(d => d.status === "reserved").map(d => ({ awardId: d.awardId, count: d.count })),
    banes: check.banes.filter(d => d.status === "reserved").map(d => ({ awardId: d.awardId, count: d.count })),
    advantage: check.advantage?.status === "reserved" ? check.advantage.awardId : null,
    leadProficiency: check.type === "save" ? null : ctx.prof(check.pid, ap, check.ability)
  };
  log(run, ctx, "check.frozen", { checkId: check.id }, { gmOnly: false, audience: auditFor(run, check) });
  return {
    rollRequest: {
      checkId: check.id,
      pid: check.pid,
      actorUuid: run.participants[check.pid]?.actorUuid ?? check.actorUuid ?? null,
      kind: check.type === "save" ? "save" : ap.kind,
      key: ap?.key ?? null,
      ability: check.ability,
      advantage: !!check.frozen.advantage,
      dc: check.type === "save" ? check.saveDC : undefined,
      visibility: check.visibility
    }
  };
});

/* ------------------------------------------------------------------ */
/*  Results                                                            */
/* ------------------------------------------------------------------ */

/**
 * Submit the d20 result for a frozen check.
 *  source: "native" (roll made through the module), "chat" (existing Foundry chat roll), "manual" (GM override for
 *  physical dice), "fixed" (test adapter). nativeTotal excludes challenge dice; the engine adds them exactly once.
 */
on("submitResult", (run, cmd, ctx, events) => {
  const check = getCheck(run, cmd.checkId);
  if (cmd.source === "manual") requireGM(cmd.user); else requireControl(run, cmd.user, check.pid);
  if (check.result && check.status !== "frozen") {
    return { duplicate: true, total: check.result.total };
  }
  if (check.status !== "frozen") fail("state", "Roll first.");
  if (cmd.resultKey) {
    if (run.usedResults[cmd.resultKey] && run.usedResults[cmd.resultKey] !== check.id) fail("reused", "That roll result has already been used for another attempt.");
    run.usedResults[cmd.resultKey] = check.id;
  }
  if (cmd.source === "chat") {
    if (cmd.rolledAt != null && cmd.rolledAt < check.frozen.at && (check.frozen.aid.length || check.frozen.benefits.length || check.frozen.banes.length)) {
      // challenge dice cannot apply retroactively to a d20 rolled before declarations froze
      if (!cmd.user.isGM || !cmd.gmCorrection) {
        for (const a of check.aid) if (a.status === "reserved") { a.status = "released"; a.releaseReason = "Roll predates the frozen declarations."; }
        for (const d of [...check.benefits, ...check.banes]) if (d.status === "reserved") { d.status = "released"; d.releaseReason = "Roll predates the frozen declarations."; }
        check.retroactiveDiceDropped = true;
      }
    }
  }
  const nativeTotal = Number(cmd.nativeTotal);
  if (!Number.isFinite(nativeTotal)) fail("total", "A numeric total is required.");
  // challenge dice: roll now (after the frozen declarations), unless faces are supplied by the GM/test adapter
  const supplied = cmd.faces ?? {};
  const contributions = [];
  let i = 0;
  for (const a of check.aid.filter(x => x.status === "reserved")) {
    const face = supplied.aid?.[i++] ?? ctx.d4();
    a.face = face;
    a.contribution = aidContribution(a.kind, face);
    contributions.push({ kind: "aid", pid: a.pid, aidKind: a.kind, face, value: a.contribution });
  }
  let bi = 0;
  for (const d of check.benefits.filter(x => x.status === "reserved")) {
    d.faces = [];
    for (let n = 0; n < d.count; n++) d.faces.push(supplied.benefit?.[bi++] ?? ctx.d4());
    contributions.push({ kind: "benefit", awardId: d.awardId, faces: d.faces, value: sum(d.faces), pool: d.pool });
  }
  let ni = 0;
  for (const d of check.banes.filter(x => x.status === "reserved")) {
    d.faces = [];
    for (let n = 0; n < d.count; n++) d.faces.push(supplied.bane?.[ni++] ?? ctx.d4());
    contributions.push({ kind: "bane", awardId: d.awardId, faces: d.faces, value: -sum(d.faces), pool: d.pool });
  }
  if (check.stateBanes?.count) {
    const faces = Array.from({ length: check.stateBanes.count }, () => supplied.bane?.[ni++] ?? ctx.d4());
    contributions.push({ kind: "bane", awardId: null, condition: check.stateBanes.used, faces, value: -sum(faces), pool: "condition" });
    markStateBanesUsed(run, check.pid, check.stateBanes.used);
  }
  const challengeSum = sum(contributions.map(c => c.value));
  const total = cmd.includesChallengeDice ? nativeTotal : nativeTotal + challengeSum;
  check.result = {
    nativeTotal: cmd.includesChallengeDice ? nativeTotal - challengeSum : nativeTotal,
    d20: cmd.d20 ?? null,
    source: cmd.source ?? "native",
    messageId: cmd.messageId ?? null,
    resultKey: cmd.resultKey ?? null,
    contributions,
    challengeSum,
    total,
    tier: null,
    at: ctx.now()
  };
  check.status = "rolled";
  log(run, ctx, "check.rolled", { checkId: check.id, total, source: check.result.source }, { gmOnly: false, audience: auditFor(run, check) });
  const hold = cmd.hold ?? (run.def.defaults.dice.postRollHold || check.holdRequested);
  if (hold) {
    check.status = "held";
    return { held: true, total };
  }
  return finalizeCheck(run, check, ctx, events);
});

/** Lead asks for the post-d20 hold before rolling (native features that act before success is known). */
on("requestHold", (run, cmd, ctx) => {
  const check = getCheck(run, cmd.checkId);
  requireControl(run, cmd.user, check.pid);
  if (check.result) fail("late", "Already rolled.");
  check.holdRequested = !!cmd.value;
});

/** A native reroll during the hold: only the d20 result changes; committed challenge dice keep their faces. */
on("nativeReroll", (run, cmd, ctx) => {
  const check = getCheck(run, cmd.checkId);
  requireControl(run, cmd.user, check.pid);
  if (check.status !== "held") fail("state", "Rerolls before finalizing need the hold; afterwards use a GM correction.");
  if (cmd.resultKey) {
    if (run.usedResults[cmd.resultKey] && run.usedResults[cmd.resultKey] !== check.id) fail("reused", "That roll result has already been used.");
    run.usedResults[cmd.resultKey] = check.id;
  }
  check.result.history = [...(check.result.history ?? []), { nativeTotal: check.result.nativeTotal, d20: check.result.d20, feature: cmd.feature ?? "reroll" }];
  check.result.nativeTotal = Number(cmd.nativeTotal);
  check.result.d20 = cmd.d20 ?? null;
  check.result.total = check.result.nativeTotal + check.result.challengeSum;
  log(run, ctx, "check.nativeReroll", { checkId: check.id, feature: cmd.feature ?? "reroll" }, { gmOnly: false, audience: auditFor(run, check) });
});

on("finalize", (run, cmd, ctx, events) => {
  const check = getCheck(run, cmd.checkId);
  requireControl(run, cmd.user, check.pid);
  if (check.status !== "held") fail("state", "Nothing is held.");
  return finalizeCheck(run, check, ctx, events);
});

function finalizeCheck(run, check, ctx, events) {
  if (check.type === "save") {
    const r = occ.finalizeSave(run, check, ctx, events);
    const o = run.occurrences[check.occurrenceId];
    const sv = o?.save ?? {};
    const info = { leadPid: check.pid, events, source: { kind: "save", occurrenceId: o?.id, pid: check.pid } };
    if (r.success) applyEffects(run, ctx, sv.successEffects ?? [], info);
    else {
      applyEffects(run, ctx, sv.failEffects ?? [], info);
      if (sv.failBy && r.total <= check.saveDC - Number(sv.failBy.margin ?? 5)) applyEffects(run, ctx, sv.failBy.effects ?? [], info);
    }
    return r;
  }
  const action = findAction(run.def, check.actionId);
  const bands = check.frozen.bands;
  let tier = tierForTotal(bands, check.result.total);
  tier = applyNaturals(run, check, bands, tier);
  check.result.tier = tier;
  check.status = "complete";
  // commit allowances and spends exactly once
  spendMain(run, check.pid, check.id);
  for (const a of check.aid.filter(x => x.status === "reserved")) {
    a.status = "committed";
    spendAid(run, a.pid, check.id);
    if (contributionChangedTier(bands, check.result.total, a.contribution)) {
      a.changedTier = true;
      run.stats.assistsChangedTier += 1;
    }
  }
  spendDice(run, check);
  if (check.frozen.advantage) {
    const aw = run.awards.find(w => w.id === check.frozen.advantage);
    if (aw) { aw.spent = aw.count; aw.status = "spent"; }
    check.advantage.status = "committed";
  }
  const st = run.actions[action.id];
  st.locks[String(run.round)] = check.id;
  st.attempts.push({ checkId: check.id, pid: check.pid, round: run.round, tier, total: check.result.total });
  st.lastTier = tier;
  if (check.type === "group-member") return occ.groupMemberDone(run, check, ctx, events, finalizeGroupOutcome);
  const outcome = action.outcomes?.[tier] ?? { effects: [] };
  log(run, ctx, "check.complete", { checkId: check.id, actionId: action.id, pid: check.pid, tier, total: check.result.total }, { gmOnly: false, audience: auditFor(run, check) });
  applyEffects(run, ctx, outcome.effects ?? [], { action, check, tier, leadPid: check.pid, events, source: { kind: "outcome", actionId: action.id, checkId: check.id, tier } });
  events.push({ kind: "checkComplete", checkId: check.id, gm: true, public: check.visibility === "public", pids: [check.pid, ...check.aid.map(a => a.pid)] });
  return { tier, total: check.result.total };
}

function applyNaturals(run, check, bands, tier) {
  const nat = run.def.defaults.natural;
  if (check.result.d20 === 20 && nat.nat20) {
    const idx = bands.findIndex(b => b.key === tier);
    return bands[Math.min(bands.length - 1, idx + 1)].key;
  }
  if (check.result.d20 === 1 && nat.nat1) {
    const idx = bands.findIndex(b => b.key === tier);
    return bands[Math.max(0, idx - 1)].key;
  }
  return tier;
}

function spendDice(run, check) {
  for (const d of [...check.benefits, ...check.banes].filter(x => x.status === "reserved")) {
    d.status = "spent";
    const award = run.awards.find(w => w.id === d.awardId);
    award.spent += d.count;
    if (award.spent >= award.count) award.status = "spent";
  }
}

export function finalizeGroupOutcome(run, group, ctx, events, { adjudicated = null } = {}) {
  const action = findAction(run.def, group.actionId);
  const members = group.roster.filter(p => !group.excused.includes(p));
  const results = members.map(p => run.checks[group.checks[p]]).filter(Boolean);
  const qualifying = results.filter(c => action.group.qualify.includes(c.result.tier)).length;
  const needed = groupNeeded(action.group, members.length);
  let tier;
  if (adjudicated) tier = adjudicated;
  else tier = qualifying >= needed ? (action.group.successTier ?? "success") : (action.group.failureTier ?? "failure");
  group.status = "complete";
  group.outcome = { tier, qualifying, needed, of: members.length };
  const st = run.actions[action.id];
  st.locks[String(run.round)] = `group:${group.id}`;
  st.lastTier = tier;
  log(run, ctx, "group.complete", { groupId: group.id, tier, qualifying, needed }, { gmOnly: false });
  const outcome = action.outcomes?.[tier] ?? { effects: [] };
  applyEffects(run, ctx, outcome.effects ?? [], { action, check: null, tier, leadPid: null, group, events, source: { kind: "group", actionId: action.id, groupId: group.id, tier } });
  events.push({ kind: "groupComplete", gm: true, public: true, groupId: group.id });
  return { tier, qualifying, needed };
}

export function groupNeeded(spec, n) {
  if (spec.count != null) return Number(spec.count);
  return Math.ceil((Number(spec.percent ?? 50) / 100) * n);
}

/* ------------------------------------------------------------------ */
/*  Group actions                                                      */
/* ------------------------------------------------------------------ */

on("startGroup", (run, cmd, ctx, events) => {
  requireLive(run);
  const action = findAction(run.def, cmd.actionId);
  if (!action?.group) fail("group", "Not a group action.");
  if (!cmd.user.isGM && !(cmd.pid && canControl(run, cmd.user, cmd.pid))) fail("permission", "You cannot start that group action.");
  const avail = actionAvailability(run, action.id);
  if (!avail.ok) fail("unavailable", avail.reason);
  if (Object.values(run.groups).some(g => g.actionId === action.id && g.round === run.round && g.status === "open")) fail("dup", "Already in progress.");
  const roster = run.order.filter(pid => hasMain(run, pid) && (!action.who || evaluate(action.who, run, { pid })));
  const g = { id: ctx.idGen("grp"), actionId: action.id, round: run.round, roster, excused: [], checks: {}, completed: [], status: roster.length ? "open" : "needs-gm", outcome: null };
  run.groups[g.id] = g;
  log(run, ctx, "group.started", { groupId: g.id, actionId: action.id, roster }, { gmOnly: false });
  events.push({ kind: "groupStarted", public: true, gm: true, groupId: g.id });
  return { groupId: g.id, needed: groupNeeded(action.group, roster.length), roster };
});

on("excuseFromGroup", (run, cmd, ctx, events) => {
  requireGM(cmd.user);
  const g = run.groups[cmd.groupId];
  if (!g || g.status !== "open") fail("state", "Group not open.");
  if (!g.roster.includes(cmd.pid)) fail("roster", "Not in the group.");
  if (g.completed.includes(cmd.pid)) fail("state", "Already rolled.");
  g.excused.push(cmd.pid);
  const c = g.checks[cmd.pid] && run.checks[g.checks[cmd.pid]];
  if (c && !c.result) releaseCheck(run, c, "excused");
  log(run, ctx, "group.excused", { groupId: g.id, pid: cmd.pid, reason: cmd.reason ?? "" }, { gmOnly: false });
  const members = g.roster.filter(p => !g.excused.includes(p));
  if (!members.length) { g.status = "needs-gm"; return { needsGM: true }; }
  if (members.every(p => g.completed.includes(p))) return finalizeGroupOutcome(run, g, ctx, events);
  return { needed: groupNeeded(findAction(run.def, g.actionId).group, members.length) };
});

on("declareGroupRoll", (run, cmd, ctx) => {
  requireControl(run, cmd.user, cmd.pid);
  const g = run.groups[cmd.groupId];
  if (!g || g.status !== "open") fail("state", "Group not open.");
  if (!g.roster.includes(cmd.pid) || g.excused.includes(cmd.pid)) fail("roster", "Not a participant.");
  if (g.completed.includes(cmd.pid)) return { duplicate: true, checkId: g.checks[cmd.pid] };
  if (g.checks[cmd.pid] && ["declared", "frozen", "rolled", "held"].includes(run.checks[g.checks[cmd.pid]].status)) return { checkId: g.checks[cmd.pid] };
  const action = findAction(run.def, g.actionId);
  const ap = resolveApproach(run, action, cmd.pid, cmd.approachId, cmd.user);
  const ability = cmd.ability ?? preselectAbility(run, ctx, cmd.pid, ap);
  validateAbility(ap, ability, ctx);
  const check = newCheck(run, ctx, { type: "group-member", action, pid: cmd.pid, ap, ability, user: cmd.user, groupId: g.id });
  run.checks[check.id] = check;
  g.checks[cmd.pid] = check.id;
  return { checkId: check.id };
});

on("adjudicateGroup", (run, cmd, ctx, events) => {
  requireGM(cmd.user);
  const g = run.groups[cmd.groupId];
  if (!g || !["open", "needs-gm"].includes(g.status)) fail("state", "Group not open.");
  return finalizeGroupOutcome(run, g, ctx, events, { adjudicated: cmd.tier });
});

/* ------------------------------------------------------------------ */
/*  Proposals and adjudication                                         */
/* ------------------------------------------------------------------ */

const NEUTRAL_ACK = "Sent to the GM.";

on("propose", (run, cmd, ctx, events) => {
  requireControl(run, cmd.user, cmd.pid);
  requireLive(run);
  const id = ctx.idGen("prp");
  const action = cmd.actionId ? findAction(run.def, cmd.actionId) : null;
  // detect (for the GM only) whether the guess matches a hidden approach
  let matchesHidden = null;
  if (action && cmd.approach) {
    const m = action.approaches.find(a => a.kind === cmd.approach.kind && a.key === cmd.approach.key);
    if (m && m.hidden && !knows(run, cmd.pid, approachRevealKey(action.id, m.id))) matchesHidden = m.id;
  }
  run.proposals[id] = {
    id,
    pid: cmd.pid,
    userId: cmd.user.id,
    kind: cmd.kind, // approach | newAction | resource | retry
    actionId: action?.id ?? null,
    approach: cmd.approach ?? null,
    resource: cmd.resource ?? null,
    name: cmd.name ?? null,
    text: String(cmd.text ?? "").slice(0, 500),
    status: "pending",
    matchesHidden,
    round: run.round,
    at: ctx.now(),
    ruling: null
  };
  log(run, ctx, "proposal.received", { proposalId: id, pid: cmd.pid }, { gmOnly: true });
  events.push({ kind: "proposal", gm: true, proposalId: id });
  return { proposalId: id, ack: NEUTRAL_ACK };
});

/**
 * GM ruling. decision:
 *  - "decline"   (reason)                                  spends nothing
 *  - "approach"  use the proposed (or edited) approach: {approach:{kind,key,abilities,dcs}, scope:"attempt"|"run", revealTo:[pids]}
 *  - "retry"     classify as a retry: stays locked unless exception:true (logged)
 *  - "newAction" create a distinct action: {action:{...}, scope}
 *  - "autoSuccess" resource use (spell/item): {tier} records the attempt, spends the main action once
 *  - "modifiedCheck" resource use grants a modified check: {approach, dcs}
 */
on("ruleProposal", (run, cmd, ctx, events) => {
  requireGM(cmd.user);
  const p = run.proposals[cmd.proposalId];
  if (!p || p.status !== "pending") fail("state", "That proposal is not pending.");
  const pid = p.pid;
  const reason = cmd.reason ?? "";
  if (cmd.decision === "decline") {
    p.status = "declined";
    p.ruling = { decision: "decline", reason };
    log(run, ctx, "proposal.declined", { proposalId: p.id, pid, reason }, { gmOnly: false, audience: { pids: [pid], gm: true } });
    events.push({ kind: "proposalRuled", pids: [pid], gm: true, proposalId: p.id });
    return { declined: true };
  }
  // the participant and target must still be available when approval arrives
  if (!hasMain(run, pid) && cmd.decision !== "decline") fail("no-action", "That character no longer has an action available.");
  if (cmd.decision === "retry") {
    const st = run.actions[p.actionId];
    if (cmd.exception) {
      delete st.locks[String(run.round)];
      run.overrides.push({ at: ctx.now(), kind: "retryException", actionId: p.actionId, pid, reason });
      p.status = "accepted";
      p.ruling = { decision: "retry", exception: true, reason };
      log(run, ctx, "proposal.retryException", { proposalId: p.id, actionId: p.actionId, pid, reason }, { gmOnly: false, audience: { pids: [pid], gm: true } });
    } else {
      p.status = "declined";
      p.ruling = { decision: "retry", exception: false, reason: reason || "That is a retry of an action already attempted this round." };
      log(run, ctx, "proposal.retryRefused", { proposalId: p.id, pid }, { gmOnly: false, audience: { pids: [pid], gm: true } });
    }
    events.push({ kind: "proposalRuled", pids: [pid], gm: true, proposalId: p.id });
    return { ruling: p.ruling };
  }
  if (cmd.decision === "approach" || cmd.decision === "modifiedCheck") {
    const action = findAction(run.def, p.actionId ?? cmd.actionId);
    if (!action) fail("unknown", "Unknown action.");
    let ap;
    if (p.matchesHidden && !cmd.approach) {
      ap = action.approaches.find(a => a.id === p.matchesHidden);
    } else {
      const spec = cmd.approach ?? p.approach;
      const taken = new Set(action.approaches.map(a => a.id));
      ap = { id: uniqueId(spec.key || spec.kind, taken, "ap"), kind: spec.kind, key: spec.key, abilities: spec.abilities ?? [], dcs: spec.dcs ?? {}, hidden: cmd.scope === "attempt", label: spec.label ?? null, addedBy: "gm", requireProficiency: null };
      action.approaches.push(ap);
    }
    // pin to this attempt or make available for the rest of the run; template changes only on explicit save
    run.actions[action.id].exceptions[`${pid}:${ap.id}`] = cmd.scope === "run" ? "run" : "attempt";
    if (cmd.scope === "run" && !ap.hidden) { /* public for the run */ }
    for (const r of cmd.revealTo ?? []) addKnowledge(run, ctx, r, approachRevealKey(action.id, ap.id), { source: "GM ruling", via: p.id });
    p.status = "accepted";
    p.ruling = { decision: cmd.decision, approachId: ap.id, scope: cmd.scope ?? "attempt", reason };
    log(run, ctx, "proposal.accepted", { proposalId: p.id, pid, actionId: action.id, approachId: ap.id, scope: cmd.scope ?? "attempt" }, { gmOnly: false, audience: { pids: [pid], gm: true } });
    events.push({ kind: "proposalRuled", pids: [pid], gm: true, proposalId: p.id });
    return { approachId: ap.id, actionId: action.id };
  }
  if (cmd.decision === "newAction") {
    const spec = cmd.action ?? { name: p.name ?? "New action", category: "obstacle" };
    const a = quickAddAction(run, ctx, spec, { round: run.round, scope: cmd.scope ?? "attempt", pid });
    p.status = "accepted";
    p.ruling = { decision: "newAction", actionId: a.id, reason };
    addKnowledge(run, ctx, pid, `action:${a.id}`, { source: "GM ruling", via: p.id });
    log(run, ctx, "proposal.newAction", { proposalId: p.id, pid, actionId: a.id }, { gmOnly: false, audience: { pids: [pid], gm: true } });
    events.push({ kind: "proposalRuled", pids: [pid], gm: true, proposalId: p.id });
    return { actionId: a.id };
  }
  if (cmd.decision === "autoSuccess") {
    const action = findAction(run.def, p.actionId ?? cmd.actionId);
    if (!action) fail("unknown", "Unknown action.");
    const avail = actionAvailability(run, action.id);
    if (!avail.ok) fail("unavailable", avail.reason);
    const tier = cmd.tier ?? "success";
    const check = newCheck(run, ctx, { type: action.category === "preparation" ? "prep" : "lead", action, pid, ap: { id: "adjudicated" }, ability: null, user: cmd.user });
    check.status = "complete";
    check.adjudicated = { by: "gm", reason, resource: p.resource ?? null, proposalId: p.id };
    check.result = { total: null, tier, contributions: [], challengeSum: 0, source: "adjudicated" };
    run.checks[check.id] = check;
    spendMain(run, pid, check.id);
    const st = run.actions[action.id];
    st.locks[String(run.round)] = check.id;
    st.attempts.push({ checkId: check.id, pid, round: run.round, tier, total: null, adjudicated: true });
    st.lastTier = tier;
    p.status = "accepted";
    p.ruling = { decision: "autoSuccess", tier, checkId: check.id, reason };
    log(run, ctx, "proposal.autoSuccess", { proposalId: p.id, pid, actionId: action.id, tier, resource: p.resource }, { gmOnly: false, audience: { pids: [pid], gm: true } });
    applyEffects(run, ctx, action.outcomes?.[tier]?.effects ?? [], { action, check, tier, leadPid: pid, events, source: { kind: "outcome", actionId: action.id, checkId: check.id, tier } });
    events.push({ kind: "proposalRuled", pids: [pid], gm: true, proposalId: p.id });
    return { checkId: check.id, tier };
  }
  fail("decision", "Unknown ruling.");
});

/* ------------------------------------------------------------------ */
/*  GM live editing                                                    */
/* ------------------------------------------------------------------ */

export function quickAddAction(run, ctx, spec, { round = null, scope = "run", pid = null } = {}) {
  const taken = new Set(allActions(run.def).map(a => a.id));
  const category = spec.category ?? "obstacle";
  const a = normalizeAction({
    ...spec,
    id: spec.id ?? uniqueId(spec.name ?? "action", taken, category === "preparation" ? "prep" : "act"),
    category,
    rounds: spec.rounds ?? (round ? [round] : "all"),
    required: spec.required ?? false,
    passable: spec.passable ?? true,
    approaches: (spec.approaches ?? []).map((ap, i) => ({ id: ap.id ?? `ap${i + 1}`, ...ap })),
    addedLive: { scope, pid, round: run.round }
  });
  if (category === "preparation") run.def.preparations.push(a); else run.def.actions.push(a);
  run.actions[a.id] = freshActionState(a);
  return a;
}

on("quickAdd", (run, cmd, ctx) => {
  requireGM(cmd.user);
  if (cmd.kind === "consequence") {
    const taken = new Set(run.def.consequences.map(c => c.id));
    const c = normalizeConsequence({ ...cmd.data, id: cmd.data.id ?? uniqueId(cmd.data.name ?? "consequence", taken, "cons") });
    run.def.consequences.push(c);
    log(run, ctx, "live.addConsequence", { id: c.id });
    return { id: c.id };
  }
  const a = quickAddAction(run, ctx, { ...cmd.data, category: cmd.kind === "preparation" ? "preparation" : (cmd.data.category ?? "obstacle") }, { round: cmd.data.rounds ? null : run.round, scope: cmd.scope ?? "run" });
  if (!a.hidden) for (const pid of run.order) addKnowledge(run, ctx, pid, `action:${a.id}`, { source: "GM added", silent: true });
  log(run, ctx, "live.addAction", { id: a.id, name: a.name }, { gmOnly: !!a.hidden });
  return { id: a.id };
});

/**
 * Edit a running action (never the template). Material changes to a pending, unfrozen check require the lead to
 * reconfirm; the notice never reveals a hidden DC.
 */
on("editRunAction", (run, cmd, ctx, events) => {
  requireGM(cmd.user);
  const action = findAction(run.def, cmd.actionId);
  if (!action) fail("unknown", "Unknown action.");
  const changed = [];
  if (cmd.patch.dcs) { action.dcs = { ...action.dcs, ...cmd.patch.dcs }; changed.push("dc"); }
  if (cmd.patch.approaches) {
    for (const [apId, apPatch] of Object.entries(cmd.patch.approaches)) {
      const ap = action.approaches.find(a => a.id === apId);
      if (!ap) fail("unknown", `Unknown approach ${apId}.`);
      if (apPatch.dcs) { ap.dcs = { ...ap.dcs, ...apPatch.dcs }; changed.push({ dc: apId }); }
      if (apPatch.abilities) { ap.abilities = apPatch.abilities; changed.push({ ability: apId }); }
      if (apPatch.hidden !== undefined) ap.hidden = apPatch.hidden;
    }
  }
  for (const k of ["name", "description", "gmNotes", "outcomes", "unresolved", "deadline", "rounds", "passable", "required"]) {
    if (cmd.patch[k] !== undefined) { action[k] = cmd.patch[k]; if (k === "outcomes") changed.push("outcome"); }
  }
  // validate bands
  for (const ap of action.approaches) {
    const { errors } = effectiveBands(run.def, action, ap);
    if (errors.length) fail("bands", errors.join(" "));
  }
  const material = changed.length > 0;
  if (material) {
    for (const c of Object.values(run.checks).filter(c => c.actionId === action.id && ["declared", "contested"].includes(c.status))) {
      const touches = changed.some(ch => ch === "dc" || ch === "outcome" || ch.dc === c.approachId || ch.ability === c.approachId);
      if (!touches) continue;
      const ap = action.approaches.find(a => a.id === c.approachId);
      if (ap && !(ap.abilities?.length ? ap.abilities : [ctx.nativeAbility(ap)]).includes(c.ability)) c.ability = preselectAbility(run, ctx, c.pid, ap);
      c.needsReconfirm = true;
      const dcHidden = !knowsAnyDC(run, c.pid, action, ap);
      c.notices.push({
        at: ctx.now(),
        text: dcHidden ? "The GM changed the rules for this check. Review and confirm before rolling." : describeMaterialChange(run, action, ap),
        acknowledged: false
      });
      events.push({ kind: "materialChange", pids: [c.pid], gm: true, checkId: c.id });
    }
  }
  log(run, ctx, "live.editAction", { actionId: action.id, changed: changed.map(x => typeof x === "string" ? x : Object.keys(x)[0]) });
  return { material };
});

function knowsAnyDC(run, pid, action, ap) {
  return ["partial", "success", "exceptional", "failure"].some(t => knows(run, pid, dcKey(action.id, ap.id, t)));
}

function describeMaterialChange(run, action, ap) {
  const { bands } = effectiveBands(run.def, action, ap);
  const parts = bands.filter(b => b.min !== null).map(b => `${b.label} ${b.min}`);
  return `The GM changed this check: ${parts.join(", ")}. Review and confirm before rolling.`;
}

on("gmCorrection", (run, cmd, ctx, events) => {
  requireGM(cmd.user);
  return correctCheck(run, ctx, cmd, events);
});

function correctCheck(run, ctx, cmd, events) {
  const check = getCheck(run, cmd.checkId);
  if (!check.result) fail("state", "Nothing to correct.");
  const action = findAction(run.def, check.actionId);
  const prevTier = check.result.tier;
  const prevTotal = check.result.total;
  if (cmd.nativeTotal != null) {
    check.result.nativeTotal = Number(cmd.nativeTotal);
    check.result.total = check.result.nativeTotal + check.result.challengeSum;
  }
  const bands = check.frozen?.bands ?? effectiveBands(run.def, action, action.approaches.find(a => a.id === check.approachId)).bands;
  const newTier = cmd.tier ?? tierForTotal(bands, check.result.total);
  check.result.tier = newTier;
  check.corrections = [...(check.corrections ?? []), { at: ctx.now(), reason: cmd.reason ?? "", prevTier, prevTotal, newTier, newTotal: check.result.total }];
  run.overrides.push({ at: ctx.now(), kind: "correction", checkId: check.id, reason: cmd.reason ?? "" });
  log(run, ctx, "check.corrected", { checkId: check.id, prevTier, newTier, reason: cmd.reason ?? "" }, { gmOnly: false, audience: auditFor(run, check) });
  const reconcile = [];
  if (prevTier !== newTier && check.status === "complete") {
    // Earlier effects: list them for GM reconciliation; reverse only safely reversible bookkeeping.
    const prior = run.log.filter(l => l.data?.source?.checkId === check.id && l.type.startsWith("effect."));
    for (const l of prior) reconcile.push({ seq: l.seq, type: l.type, data: l.data });
    if (cmd.applyNewOutcome) {
      applyEffects(run, ctx, action.outcomes?.[newTier]?.effects ?? [], { action, check, tier: newTier, leadPid: check.pid, events, source: { kind: "correction", actionId: action.id, checkId: check.id, tier: newTier } });
    }
  }
  return { prevTier, newTier, reconcile };
}

/* ------------------------------------------------------------------ */
/*  Roster                                                             */
/* ------------------------------------------------------------------ */

on("addParticipant", (run, cmd, ctx) => {
  requireGM(cmd.user);
  if (run.participants[cmd.participant.id]) fail("dup", "Already participating.");
  addParticipantState(run, cmd.participant, { main: !!cmd.main, aid: !!cmd.aid });
  const p = run.participants[cmd.participant.id];
  if (run.phase === "preparation") { p.allow.prep = !!cmd.main; p.allow.prepAid = !!cmd.aid; p.allow.main = true; p.allow.aid = true; }
  for (const [k, v] of Object.entries(run.partyKnowledge)) if (v.includeLate) run.knowledge[p.id][k] = v;
  log(run, ctx, "roster.added", { pid: p.id, main: !!cmd.main, aid: !!cmd.aid }, { gmOnly: false });
});

on("setParticipant", (run, cmd, ctx) => {
  requireGM(cmd.user);
  const p = run.participants[cmd.pid];
  if (!p) fail("unknown", "Unknown participant.");
  if (cmd.condition) p.condition = cmd.condition;
  if (cmd.eligible !== undefined) p.eligible = !!cmd.eligible;
  for (const k of ["main", "aid", "prep", "prepAid"]) if (cmd[k] !== undefined) p.allow[k] = !!cmd[k];
  if (cmd.owners) p.owners = cmd.owners.slice();
  log(run, ctx, "roster.changed", { pid: p.id, condition: p.condition, eligible: p.eligible, allow: { ...p.allow }, reason: cmd.reason ?? "" }, { gmOnly: false });
});

/** Replacement token or transformation joins the existing participant: it cannot refresh a spent allowance. */
on("associateToken", (run, cmd, ctx) => {
  requireGM(cmd.user);
  const p = run.participants[cmd.pid];
  if (!p) fail("unknown", "Unknown participant.");
  if (!p.tokenUuids.includes(cmd.tokenUuid)) p.tokenUuids.push(cmd.tokenUuid);
  if (cmd.actorUuid) p.aliases = [...new Set([...(p.aliases ?? []), cmd.actorUuid])];
  log(run, ctx, "roster.associated", { pid: p.id, tokenUuid: cmd.tokenUuid });
});

on("syncOwners", (run, cmd, ctx) => {
  requireGM(cmd.user);
  for (const [pid, owners] of Object.entries(cmd.owners ?? {})) if (run.participants[pid]) run.participants[pid].owners = owners.slice();
});

/** GM hard reset: this character is back where they stood when the round opened —
 *  not passed, active, eligible, action and Aid available. Results already rolled stand. */
on("resetParticipantRound", (run, cmd, ctx) => {
  requireGM(cmd.user);
  requireLive(run);
  const p = run.participants[cmd.pid];
  if (!p) fail("unknown", "Unknown participant.");
  p.readiness = "none";
  p.condition = "active";
  p.eligible = true;
  if (run.phase === "preparation") { p.allow.prep = true; p.allow.prepAid = true; }
  else { p.allow.main = true; p.allow.aid = true; }
  log(run, ctx, "roster.reset", { pid: p.id, round: run.round, reason: cmd.reason ?? "" }, { gmOnly: false });
});

on("gmRecordPass", (run, cmd, ctx) => {
  requireGM(cmd.user);
  const p = run.participants[cmd.pid];
  p.readiness = "passed";
  log(run, ctx, "pc.pass", { pid: cmd.pid, byGM: true, reason: cmd.reason ?? "" }, { gmOnly: false });
});

/** Correct a mistaken allowance entry with a reason. */
on("gmSetAllowance", (run, cmd, ctx) => {
  requireGM(cmd.user);
  const p = run.participants[cmd.pid];
  if (!p) fail("unknown", "Unknown participant.");
  p.allow[cmd.key] = !!cmd.value;
  run.overrides.push({ at: ctx.now(), kind: "allowance", pid: cmd.pid, key: cmd.key, value: !!cmd.value, reason: cmd.reason ?? "" });
  log(run, ctx, "roster.allowance", { pid: cmd.pid, key: cmd.key, value: !!cmd.value, reason: cmd.reason ?? "" }, { gmOnly: false });
});

/* ------------------------------------------------------------------ */
/*  Knowledge                                                          */
/* ------------------------------------------------------------------ */

on("reveal", (run, cmd, ctx, events) => {
  requireGM(cmd.user);
  const to = cmd.to === "party" ? "party" : (cmd.to ?? []);
  if (to === "party") {
    run.partyKnowledge[cmd.key] = { at: ctx.now(), source: cmd.source ?? "GM", includeLate: !!cmd.includeLate };
    for (const pid of run.order) addKnowledge(run, ctx, pid, cmd.key, { source: cmd.source ?? "GM", silent: true });
  } else for (const pid of to) addKnowledge(run, ctx, pid, cmd.key, { source: cmd.source ?? "GM" });
  log(run, ctx, "knowledge.revealed", { key: cmd.key, to }, { gmOnly: to !== "party", audience: to === "party" ? null : { pids: to, gm: true } });
  events.push({ kind: "reveal", gm: true, pids: to === "party" ? run.order : to });
});

/** A PC shares something they know with chosen characters; only the audience learns that it happened. */
on("share", (run, cmd, ctx, events) => {
  requireControl(run, cmd.user, cmd.pid);
  if (!knows(run, cmd.pid, cmd.key)) fail("unknown", "You can only share what this character knows.");
  const to = cmd.to === "party" ? run.order.filter(p => p !== cmd.pid) : cmd.to;
  for (const pid of to) addKnowledge(run, ctx, pid, cmd.key, { source: `shared by ${run.participants[cmd.pid].name}`, from: cmd.pid });
  run.shares.push({ at: ctx.now(), from: cmd.pid, to, key: cmd.key });
  log(run, ctx, "knowledge.shared", { from: cmd.pid, to, key: cmd.key }, { gmOnly: false, audience: { pids: [cmd.pid, ...to], gm: true } });
  events.push({ kind: "reveal", gm: true, pids: [cmd.pid, ...to] });
});

/* ------------------------------------------------------------------ */
/*  Costs                                                              */
/* ------------------------------------------------------------------ */

on("decideCost", (run, cmd, ctx, events) => {
  const cost = run.costs[cmd.costId];
  if (!cost || cost.status !== "offered") fail("state", "No pending offer.");
  if (cost.decider === "gm") requireGM(cmd.user); else requireControl(run, cmd.user, cost.decider);
  cost.status = cmd.accept ? "accepted" : "declined";
  cost.decidedAt = ctx.now();
  cost.consent = cmd.consent ?? null;
  log(run, ctx, cmd.accept ? "cost.accepted" : "cost.declined", { costId: cost.id }, { gmOnly: false, audience: cost.visibility === "public" ? null : { pids: cost.targets, gm: true } });
  if (cmd.accept) {
    const action = findAction(run.def, cost.actionId);
    occ.payCost(run, ctx, cost, { action, events, applyThen: (effects) => applyEffects(run, ctx, effects, { action, check: run.checks[cost.checkId] ?? null, tier: cost.tier, leadPid: cost.leadPid, events, source: { kind: "cost", costId: cost.id, actionId: cost.actionId } }) });
  }
  events.push({ kind: "costDecided", gm: true, pids: cost.targets });
});

/* ------------------------------------------------------------------ */
/*  Round close, endings, fallbacks (see roundclose.js)                */
/* ------------------------------------------------------------------ */

on("previewRoundClose", (run, cmd, ctx) => { requireGM(cmd.user); return previewRoundClose(run, ctx); });
on("closeRound", (run, cmd, ctx, events) => { requireGM(cmd.user); requireLive(run); return closeRound(run, ctx, cmd, events); });
on("previewFallback", (run, cmd, ctx) => { requireGM(cmd.user); return previewFallback(run, ctx, cmd); });
on("applyFallback", (run, cmd, ctx, events) => { requireGM(cmd.user); requireLive(run); return applyFallback(run, ctx, cmd, events); });
on("previewEndEarly", (run, cmd, ctx) => { requireGM(cmd.user); return previewEndEarly(run, ctx, cmd); });
on("endEarly", (run, cmd, ctx, events) => { requireGM(cmd.user); return endEarly(run, ctx, cmd, events); });
on("chooseEnding", (run, cmd, ctx, events) => { requireGM(cmd.user); return chooseEnding(run, ctx, cmd, events); });
on("settleNarratively", (run, cmd, ctx, events) => {
  requireGM(cmd.user);
  const st = run.actions[cmd.actionId];
  if (!st) fail("unknown", "Unknown action.");
  st.resolved = true;
  st.resolvedBy = { kind: "narrative", reason: cmd.reason ?? "" };
  run.overrides.push({ at: ctx.now(), kind: "narrative", actionId: cmd.actionId, reason: cmd.reason ?? "" });
  log(run, ctx, "action.settled", { actionId: cmd.actionId, reason: cmd.reason ?? "" }, { gmOnly: false });
});

/* ------------------------------------------------------------------ */
/*  Consequence occurrences (see occurrences.js)                       */
/* ------------------------------------------------------------------ */

on("unsettleAction", (run, cmd, ctx) => {
  requireGM(cmd.user);
  const st = run.actions[cmd.actionId];
  if (!st) fail("unknown", "Unknown action.");
  if (st.resolvedBy?.kind !== "narrative") fail("state", "Only a switch you set can be turned off.");
  st.resolved = false;
  st.resolvedBy = null;
  log(run, ctx, "action.unsettled", { actionId: cmd.actionId }, { gmOnly: true });
});

on("setState", (run, cmd, ctx) => {
  requireGM(cmd.user);
  if (!findState(run.def, cmd.state)) fail("unknown", "Unknown condition.");
  if (!run.participants[cmd.pid]) fail("unknown", "Unknown character.");
  const logFn = (r, c, type, data, source, vis, audience) => log(r, c, `effect.${type}`, { ...data, source }, { gmOnly: vis === "gm", audience });
  return changeState(run, ctx, cmd.pid, cmd.state, cmd.set != null ? { set: cmd.set } : { delta: cmd.delta ?? 0 }, { kind: "gm" }, logFn);
});

on("chooseTargets", (run, cmd, ctx) => {
  requireGM(cmd.user);
  return occ.chooseTargets(run, ctx, cmd);
});

on("submitSave", (run, cmd, ctx, events) => occ.submitSave(run, ctx, cmd, events, { canControl, requireGM, finalizeCheck }));
on("requestSaveRoll", (run, cmd, ctx) => occ.requestSaveRoll(run, ctx, cmd, { canControl }));
on("prepareApplication", (run, cmd, ctx) => { requireGM(cmd.user); return occ.prepareApplication(run, ctx, cmd); });
on("confirmApplication", (run, cmd, ctx, events) => { requireGM(cmd.user); return occ.confirmApplication(run, ctx, cmd, events); });
on("recordDelivery", (run, cmd, ctx, events) => {
  requireGM(cmd.user);
  const r = occ.recordDelivery(run, ctx, cmd, events);
  occ.drainPendingThen(run, ctx, applyEffects, findAction);
  return r;
});
on("reconcileDelivery", (run, cmd, ctx) => {
  requireGM(cmd.user);
  const r = occ.reconcileDelivery(run, ctx, cmd);
  occ.drainPendingThen(run, ctx, applyEffects, findAction);
  return r;
});
on("bindOccurrence", (run, cmd, ctx) => { requireGM(cmd.user); return occ.bindOccurrence(run, ctx, cmd); });
on("waiveOccurrence", (run, cmd, ctx) => { requireGM(cmd.user); return occ.setOccurrenceStatus(run, ctx, cmd, "waived"); });
on("expireOccurrence", (run, cmd, ctx) => { requireGM(cmd.user); return occ.setOccurrenceStatus(run, ctx, cmd, "expired"); });
on("supersedeOccurrence", (run, cmd, ctx) => { requireGM(cmd.user); return occ.setOccurrenceStatus(run, ctx, cmd, "superseded"); });
on("markNarrativeHandled", (run, cmd, ctx) => { requireGM(cmd.user); return occ.setOccurrenceStatus(run, ctx, cmd, "applied", { handled: true }); });
on("reconcileTargets", (run, cmd, ctx) => { requireGM(cmd.user); return occ.reconcileTargets(run, ctx, cmd); });
on("linkOccurrenceActor", (run, cmd, ctx) => {
  requireGM(cmd.user);
  const o = run.occurrences[cmd.occurrenceId];
  if (!o?.enemies) fail("unknown", "That consequence adds no creatures.");
  o.enemies.actorUuid = cmd.actorUuid;
  if (cmd.actorName) o.enemies.actorName = cmd.actorName;
  for (const d of Object.values(o.deliveries)) if (d.kind === "spawn" && ["planned", "failed"].includes(d.status)) { d.actorUuid = cmd.actorUuid; d.actorName = o.enemies.actorName; if (d.status === "failed") d.status = "planned"; }
  log(run, ctx, "occ.actorLinked", { occurrenceId: o.id, actorUuid: cmd.actorUuid });
});
on("clearCycle", (run, cmd, ctx) => {
  requireGM(cmd.user);
  if (!run.pendingCycle) fail("none", "No cycle to acknowledge.");
  log(run, ctx, "round.cycleAcknowledged", { cycles: run.pendingCycle.cycles.length });
  run.pendingCycle = null;
});

on("handleReminder", (run, cmd, ctx) => {
  requireGM(cmd.user);
  const r = run.reminders.find(x => x.id === cmd.reminderId);
  if (!r) fail("unknown", "Unknown reminder.");
  r.status = "handled";
  r.handledAt = ctx.now();
});

/* ------------------------------------------------------------------ */
/*  Rest                                                               */
/* ------------------------------------------------------------------ */

function restAffected(run) {
  const awards = run.awards.filter(a => a.status === "active" && (a.expiry === "longRest" || !a.carryForward || a.kind === "advantage"));
  const reservations = [];
  for (const c of Object.values(run.checks)) {
    if (!["declared", "contested"].includes(c.status)) continue;
    for (const d of [...c.benefits, ...c.banes]) if (["reserved", "held"].includes(d.status) && awards.some(a => a.id === d.awardId)) reservations.push({ checkId: c.id, awardId: d.awardId });
    if (c.advantage?.status === "reserved" && awards.some(a => a.id === c.advantage.awardId)) reservations.push({ checkId: c.id, awardId: c.advantage.awardId });
  }
  return { awards: awards.map(a => ({ id: a.id, kind: a.kind, owner: a.owner, remaining: a.count - a.spent })), reservations };
}

on("partyRestPreview", (run, cmd) => { requireGM(cmd.user); return restAffected(run); });

/** Explicit party-wide GM reset (long rest). Never alters a completed roll. Does not replenish allowances. */
on("partyRest", (run, cmd, ctx) => {
  requireGM(cmd.user);
  const affected = restAffected(run);
  const ids = new Set(affected.awards.map(a => a.id));
  for (const c of Object.values(run.checks)) {
    if (!["declared", "contested"].includes(c.status)) continue;
    for (const d of [...c.benefits, ...c.banes]) if (ids.has(d.awardId) && ["reserved", "held"].includes(d.status)) { d.status = "released"; d.releaseReason = "Expired on a long rest."; }
    if (c.advantage && ids.has(c.advantage.awardId)) c.advantage = null;
  }
  for (const a of run.awards) if (ids.has(a.id)) { a.status = "expired"; a.expiredBy = "longRest"; }
  log(run, ctx, "party.rest", { expired: [...ids] }, { gmOnly: false });
  return affected;
});

/* ------------------------------------------------------------------ */
/*  Undo                                                               */
/* ------------------------------------------------------------------ */

function undoAnalysis(run, entry) {
  const later = run.log.filter(l => l.seq > entry.seq);
  const snap = entry.snapshot;
  const disclosures = [];
  for (const [pid, known] of Object.entries(run.knowledge)) {
    for (const k of Object.keys(known)) if (!snap.knowledge?.[pid]?.[k]) disclosures.push({ pid, key: k });
  }
  const worldChanges = [];
  for (const o of Object.values(run.occurrences)) {
    for (const [slot, d] of Object.entries(o.deliveries ?? {})) {
      const prev = snap.occurrences?.[o.id]?.deliveries?.[slot];
      if (["applied", "applying", "uncertain"].includes(d.status) && prev?.status !== d.status) worldChanges.push({ occurrenceId: o.id, slot, status: d.status, label: d.label });
    }
  }
  const spends = [];
  for (const a of run.awards) {
    const prev = snap.awards?.find(x => x.id === a.id);
    if ((prev?.spent ?? 0) !== a.spent) spends.push({ awardId: a.id, from: prev?.spent ?? 0, to: a.spent });
  }
  return {
    dependent: later.map(l => ({ seq: l.seq, type: l.type })),
    queued: Object.values(run.occurrences).filter(o => !snap.occurrences?.[o.id]).map(o => ({ id: o.id, name: o.name })),
    spends,
    worldChanges,
    disclosures,
    playerDecisions: later.filter(l => !l.gmOnly && /^(check\.|aid\.|cost\.|pc\.)/.test(l.type)).map(l => ({ seq: l.seq, type: l.type }))
  };
}

on("undoPreview", (run, cmd) => {
  requireGM(cmd.user);
  const entry = run.undo[run.undo.length - 1 - (cmd.steps ?? 0)];
  if (!entry) fail("none", "Nothing to undo.");
  return { target: { seq: entry.seq, type: entry.type }, ...undoAnalysis(run, entry) };
});

/**
 * Revert bookkeeping to before the most recent command. World changes, disclosures and player decisions are not
 * erased: knowledge stays (players cannot forget), applied deliveries stay recorded and are flagged for
 * reconciliation, processed request IDs stay so nothing re-applies.
 */
on("undo", (run, cmd, ctx) => {
  requireGM(cmd.user);
  const entry = run.undo.pop();
  if (!entry) fail("none", "Nothing to undo.");
  const analysis = undoAnalysis(run, entry);
  const keepKnowledge = clone(run.knowledge);
  const keepPartyKnowledge = clone(run.partyKnowledge);
  const keepOcc = clone(run.occurrences);
  const keepProcessed = clone(run.processed);
  const keepLog = run.log;
  const keepUndo = run.undo;
  const keepUsed = clone(run.usedResults);
  const snap = clone(entry.snapshot);
  for (const k of Object.keys(run)) delete run[k];
  Object.assign(run, snap);
  run.knowledge = keepKnowledge;
  run.partyKnowledge = keepPartyKnowledge;
  run.processed = keepProcessed;
  run.usedResults = keepUsed;
  run.log = keepLog;
  run.undo = keepUndo;
  // keep any occurrence whose world delivery already happened, flagged for reconciliation
  for (const w of analysis.worldChanges) {
    run.occurrences[w.occurrenceId] = keepOcc[w.occurrenceId];
    run.occurrences[w.occurrenceId].needsReconciliation = { reason: "undo", at: ctx.now() };
  }
  run.seq = Math.max(run.seq, keepLog[keepLog.length - 1]?.seq ?? 0);
  log(run, ctx, "undo", { reverted: entry.type, reason: cmd.reason ?? "", flagged: analysis.worldChanges.length, disclosures: analysis.disclosures.length });
  return analysis;
});

/* ------------------------------------------------------------------ */
/*  Public result helper                                               */
/* ------------------------------------------------------------------ */

export function publicResultOf(run, check) {
  if (!check?.result) return null;
  return { pid: check.pid, total: check.result.total, tier: check.result.tier, tierLabel: tierLabel(run.def, check.result.tier) };
}

export { NEUTRAL_ACK };
