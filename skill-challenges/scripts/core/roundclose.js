/**
 * Round close, endings, fallbacks and early endings.
 *
 * Order at a GM-confirmed close:
 *   1. refuse if checks or group actions are unsettled, or an impassable required obstacle still blocks
 *   2. collect due events (deadlines, triggers, scheduled consequences, expiring boons)
 *   3. apply them by authored priority (ascending), then stable authored order
 *   4. evaluate endings against current values; ties at the highest priority pause for the GM
 *   5. otherwise discard unused allowances and open the next round
 * Previews run the same code on a copy with dice disabled, so previewing never fires anything.
 */
import { evaluate, describe } from "./criteria.js";
import { allActions, findAction } from "./schema.js";
import { clone, fail, stableSort } from "./util.js";
import { applyEffects, markResolved } from "./effects.js";
import * as occ from "./occurrences.js";
import { enterRound, hasMain, inWindow, log, actionAvailability } from "./engine.js";

const OPEN = ["declared", "contested", "frozen", "rolled", "held"];

function previewCtx(ctx) {
  let n = 0;
  return { ...ctx, idGen: p => `preview-${p}-${++n}`, d4: () => 0, rollFormula: () => ({ total: 0, preview: true }) };
}

function isFinalRound(run) {
  return !run.def.rounds.openEnded && run.def.rounds.count != null && run.round >= Number(run.def.rounds.count);
}

/** Obstacles that hold the round open, with the facts the GM needs. */
export function blockers(run) {
  const out = [];
  for (const a of run.def.actions) {
    if (a.category !== "obstacle" || a.passable || !a.required) continue;
    const st = run.actions[a.id];
    if (st.resolved || st.expired) continue;
    if (!st.unlocked) continue;
    const dueNow = a.deadline != null ? a.deadline <= run.round : inWindow(a, run.round) && !inWindow(a, run.round + 1);
    if (!dueNow) continue;
    const avail = actionAvailability(run, a.id);
    out.push({
      actionId: a.id,
      name: a.name,
      reason: avail.ok ? "Still open: someone could attempt it." : `No remaining legal attempt (${avail.reason})`,
      legalAttemptRemains: avail.ok && run.order.some(p => hasMain(run, p)),
      withActions: run.order.filter(p => hasMain(run, p)).map(p => ({ pid: p, name: run.participants[p].name }))
    });
  }
  return out;
}

export function rulingsFor(run) {
  return {
    fallbacks: run.def.fallbacks.map(f => ({ id: f.id, name: f.name, gmText: f.gmText ?? "", cost: f.cost ?? null, opens: f.freshActions ?? null })),
    narrative: true,
    failureEndings: run.def.endings.filter(e => e.kind === "failure" || e.kind === "defeat").map(e => ({ id: e.id, name: e.name }))
  };
}

function collectDue(run) {
  const due = [];
  let order = 0;
  const finalRound = isFinalRound(run);
  for (const a of allActions(run.def)) {
    if (a.category === "preparation") continue;
    const st = run.actions[a.id];
    const deadlineHere = a.deadline != null ? a.deadline === run.round : false;
    if (deadlineHere && !st.resolved && !run.deadlineFired[a.id] && st.unlocked) {
      if (a.category === "threat") due.push({ kind: "deadline", actionId: a.id, name: a.name, effects: a.unresolved?.effects ?? [], priority: a.unresolved?.priority ?? 50, order: order++, visibility: a.unresolved?.visibility ?? "gm", text: a.unresolved?.text ?? "" });
      else if (a.category === "obstacle" && a.passable) due.push({ kind: "deadline-pass", actionId: a.id, name: a.name, effects: a.unresolved?.effects ?? [], priority: a.unresolved?.priority ?? 50, order: order++, visibility: a.unresolved?.visibility ?? "public", text: a.unresolved?.text ?? "" });
      else if (a.category === "boon") due.push({ kind: "expire", actionId: a.id, name: a.name, effects: a.unresolved?.effects ?? [], priority: a.unresolved?.priority ?? 90, order: order++, visibility: "public", text: a.unresolved?.text ?? "" });
    } else if (a.category === "boon" && !st.resolved && !st.expired && a.deadline == null && inWindow(a, run.round) && !inWindow(a, run.round + 1) && !a.persistent && Array.isArray(a.rounds)) {
      due.push({ kind: "expire", actionId: a.id, name: a.name, effects: [], priority: 90, order: order++, visibility: "public", text: "" });
    }
  }
  for (const tr of run.def.triggers) {
    const count = run.triggerCounts[tr.id] ?? 0;
    const roundOk = tr.round == null || tr.round === "each" || Number(tr.round) === run.round || (tr.repeat === "deadline" && Number(tr.deadline) === run.round);
    if (!roundOk) continue;
    if (tr.repeat === "once" && count >= 1) continue;
    if (tr.limit != null && count >= tr.limit) continue;
    if (tr.repeat === "perRound" && run.triggerRounds?.[tr.id] === run.round) continue;
    if (!evaluate(tr.when, run, { finalRoundClosing: finalRound })) continue;
    due.push({ kind: "trigger", triggerId: tr.id, name: tr.name ?? tr.id, effects: tr.effects, priority: tr.priority ?? 50, order: order++, visibility: tr.visibility ?? "gm", text: tr.text ?? "" });
  }
  for (const o of Object.values(run.occurrences)) {
    if (o.status === "scheduled" && o.dueRound != null && o.dueRound <= run.round) due.push({ kind: "occurrence", occurrenceId: o.id, name: o.name, effects: [], priority: 40, order: order++, visibility: o.visibility });
  }
  return stableSort(due, d => [d.priority, d.order]);
}

/**
 * Apply the due list. Triggers fired by effects are tracked per chain; an unbounded repeat of the same trigger
 * inside one close stops at its last committed occurrence and is reported.
 */
function applyDue(run, ctx, due, events) {
  const cycles = [];
  const chainCounts = {};
  const fireTrigger = (ref, chain) => {
    const tr = run.def.triggers.find(t => t.id === ref);
    if (!tr) return;
    chainCounts[ref] = (chainCounts[ref] ?? 0) + 1;
    const total = run.triggerCounts[ref] ?? 0;
    if (tr.limit != null && total >= tr.limit) return;
    if (tr.limit == null && chainCounts[ref] > 1) {
      cycles.push({ triggerId: ref, chain: [...chain, ref], stoppedAt: chain[chain.length - 1] ?? ref });
      return;
    }
    run.triggerCounts[ref] = total + 1;
    run.triggerRounds = { ...(run.triggerRounds ?? {}), [ref]: run.round };
    applyEffects(run, ctx, tr.effects, { action: null, check: null, tier: null, leadPid: null, events, source: { kind: "trigger", triggerId: ref, round: run.round }, fireTrigger: r => fireTrigger(r, [...chain, ref]) });
  };
  for (const d of due) {
    if (d.kind === "occurrence") { occ.activate(run, ctx, run.occurrences[d.occurrenceId]); continue; }
    if (d.kind === "trigger") { fireTrigger(d.triggerId, []); continue; }
    const action = findAction(run.def, d.actionId);
    run.deadlineFired[d.actionId] = run.round;
    applyEffects(run, ctx, d.effects, { action, check: null, tier: null, leadPid: null, events, source: { kind: "deadline", actionId: d.actionId, round: run.round }, fireTrigger: r => fireTrigger(r, []) });
    if (d.kind === "deadline-pass") markResolved(run, ctx, d.actionId, { kind: "deadline" }, { kind: "deadline", actionId: d.actionId });
    if (d.kind === "expire") run.actions[d.actionId].expired = true;
    log(run, ctx, `deadline.${d.kind}`, { actionId: d.actionId, name: d.name }, { gmOnly: d.visibility === "gm" });
  }
  occ.drainPendingThen(run, ctx, applyEffects, findAction);
  return cycles;
}

function endingCandidates(run, { finalRoundClosing }) {
  const matches = run.def.endings.filter(e => !e.retreat && e.when && evaluate(e.when, run, { finalRoundClosing }));
  if (!matches.length) return { winners: [], all: [] };
  const top = Math.max(...matches.map(e => e.priority));
  return { winners: matches.filter(e => e.priority === top), all: matches };
}

function summarize(run, before) {
  return {
    round: run.round,
    phase: run.phase,
    tracks: { ...run.tracks },
    flags: { ...run.flags },
    resolved: Object.values(run.actions).filter(a => a.resolved && !before.actions[a.id]?.resolved).map(a => a.id),
    expired: Object.values(run.actions).filter(a => a.expired && !before.actions[a.id]?.expired).map(a => a.id),
    newOccurrences: Object.values(run.occurrences).filter(o => !before.occurrences[o.id] || before.occurrences[o.id].status !== o.status).map(o => ({ id: o.id, name: o.name, status: o.status, visibility: o.visibility, targets: o.targets.map(t => t.name) })),
    status: run.status,
    ending: run.ending ? { id: run.ending.id, name: run.ending.name } : null,
    pendingChoice: run.pendingChoice
  };
}

/** Core close procedure. Mutates `run`. */
function doClose(run, ctx, cmd, events) {
  if (run.pendingChoice) fail("choice", "Choose an ending first.");
  if (!["actions", "consequences"].includes(run.phase)) fail("state", "No round is open.");
  const open = Object.values(run.checks).filter(c => c.type !== "save" && OPEN.includes(c.status));
  if (open.length) fail("pending", "Settle or cancel pending checks first.", { checks: open.map(c => c.id) });
  const groups = Object.values(run.groups).filter(g => g.status === "open" || g.status === "needs-gm");
  if (groups.length) fail("pending", "A group action is still collecting rolls.", { groups: groups.map(g => g.id) });
  if (run.pendingPoolConflict) fail("pending", "Allocate the contested party die first.");
  const block = blockers(run);
  if (block.length) {
    return { blocked: true, blockers: block, rulings: rulingsFor(run) };
  }
  const before = clone(run);
  const finalRoundClosing = isFinalRound(run);
  const due = collectDue(run);
  const cycles = applyDue(run, ctx, due, events);
  if (cycles.length) {
    run.pendingCycle = { cycles, at: run.seq };
    log(run, ctx, "round.cycleStopped", { cycles }, { gmOnly: true });
  }
  const { winners } = endingCandidates(run, { finalRoundClosing });
  let outcome;
  if (winners.length === 1) {
    resolveRun(run, ctx, winners[0], events);
    outcome = { ending: winners[0].id };
  } else if (winners.length > 1) {
    run.pendingChoice = { reason: "tie", candidates: winners.map(e => e.id), round: run.round };
    log(run, ctx, "ending.tie", { candidates: run.pendingChoice.candidates }, { gmOnly: true });
    outcome = { choose: run.pendingChoice.candidates };
  } else if (finalRoundClosing) {
    run.pendingChoice = { reason: "noEnding", candidates: run.def.endings.filter(e => !e.retreat).map(e => e.id), round: run.round };
    outcome = { choose: run.pendingChoice.candidates, noEndingMatched: true };
  } else {
    // discard unused allowances, refresh for the next numbered round exactly once
    const discarded = run.order.filter(p => run.participants[p].allow.main).map(p => p);
    log(run, ctx, "round.closed", { round: run.round, discarded }, { gmOnly: false });
    enterRound(run, ctx, run.round + 1);
    outcome = { nextRound: run.round };
  }
  return { due: due.map(d => ({ kind: d.kind, name: d.name, actionId: d.actionId ?? null, triggerId: d.triggerId ?? null, occurrenceId: d.occurrenceId ?? null, priority: d.priority, visibility: d.visibility })), cycles, ...outcome, summary: summarize(run, before) };
}

export function previewRoundClose(run, ctx) {
  const copy = clone(run);
  try {
    const res = doClose(copy, previewCtx(ctx), {}, []);
    return { previewSeq: run.seq, ...res };
  } catch (e) {
    if (e.code) return { previewSeq: run.seq, error: { code: e.code, message: e.message, details: e.details } };
    throw e;
  }
}

export function closeRound(run, ctx, cmd, events) {
  if (cmd.previewSeq == null || cmd.previewSeq !== run.seq) fail("stale-preview", "Preview the round close again: something changed.");
  const res = doClose(run, ctx, cmd, events);
  if (res.blocked) {
    run.blocked = { round: run.round, blockers: res.blockers.map(b => b.actionId) };
    return res;
  }
  run.blocked = null;
  events.push({ kind: "roundClosed", public: true, gm: true });
  return res;
}

/* ------------------------------------------------------------------ */
/*  Fallbacks                                                          */
/* ------------------------------------------------------------------ */

function doFallback(run, ctx, cmd, events) {
  if (cmd.kind === "narrative") {
    const st = run.actions[cmd.actionId];
    if (!st) fail("unknown", "Unknown action.");
    markResolved(run, ctx, cmd.actionId, { kind: "narrative", reason: cmd.reason ?? "" }, { kind: "fallback", fallbackId: "narrative" });
    run.overrides.push({ at: ctx.now(), kind: "narrativePassage", actionId: cmd.actionId, reason: cmd.reason ?? "" });
    return { applied: "narrative" };
  }
  if (cmd.kind === "failureEnding") {
    const e = run.def.endings.find(x => x.id === cmd.endingId);
    if (!e) fail("unknown", "Unknown ending.");
    resolveRun(run, ctx, e, events);
    return { applied: "ending", ending: e.id };
  }
  const f = run.def.fallbacks.find(x => x.id === cmd.fallbackId);
  if (!f) fail("unknown", "Unknown fallback.");
  if (run.fallbacksUsed?.[`${f.id}:r${run.round}`]) fail("dup", "That fallback was already used this round.");
  if (f.cost) {
    const feas = occ.costFeasibility(run, f.cost);
    if (!feas.ok) fail("infeasible", feas.reason);
  }
  run.fallbacksUsed = { ...(run.fallbacksUsed ?? {}), [`${f.id}:r${run.round}`]: true };
  const info = { action: null, check: null, tier: null, leadPid: null, events, source: { kind: "fallback", fallbackId: f.id, round: run.round } };
  if (f.cost) occ.offerOrChargeCost(run, ctx, { ...f.cost, mandatory: true, who: f.cost.who ?? "party", id: f.id }, info, { applyThen: effs => applyEffects(run, ctx, effs, info) });
  applyEffects(run, ctx, f.effects, info);
  if (f.freshActions) {
    for (const id of f.freshActions.actions ?? []) {
      run.actions[id].unlocked = true;
      if (f.freshActions.when === "nextRound") run.actions[id].stageOpensRound = run.round + 1;
    }
  }
  log(run, ctx, "fallback.applied", { fallbackId: f.id, name: f.name }, { gmOnly: false });
  run.blocked = null;
  return { applied: f.id };
}

export function previewFallback(run, ctx, cmd) {
  const copy = clone(run);
  const pctx = previewCtx(ctx);
  try {
    const applied = doFallback(copy, pctx, cmd, []);
    const after = previewRoundClose(copy, pctx);
    const f = run.def.fallbacks.find(x => x.id === cmd.fallbackId);
    return { previewSeq: run.seq, applied, cost: f?.cost ?? null, roundClose: after, resources: copy.resources, resolved: Object.values(copy.actions).filter(a => a.resolved && !run.actions[a.id].resolved).map(a => a.id) };
  } catch (e) {
    if (e.code) return { previewSeq: run.seq, error: { code: e.code, message: e.message } };
    throw e;
  }
}

export function applyFallback(run, ctx, cmd, events) {
  if (cmd.previewSeq == null || cmd.previewSeq !== run.seq) fail("stale-preview", "Preview the fallback again: something changed.");
  return doFallback(run, ctx, cmd, events);
}

/* ------------------------------------------------------------------ */
/*  End early / endings                                                */
/* ------------------------------------------------------------------ */

export function previewEndEarly(run, ctx, cmd) {
  const penalties = allActions(run.def)
    .filter(a => a.category !== "preparation" && !run.actions[a.id].resolved && (a.unresolved?.effects?.length))
    .map(a => ({ actionId: a.id, name: a.name, text: a.unresolved.text ?? "", effects: a.unresolved.effects }));
  return {
    previewSeq: run.seq,
    endings: run.def.endings.filter(e => e.retreat || e.kind === "retreat" || e.kind === "abandon").map(e => ({ id: e.id, name: e.name })),
    penalties,
    preserved: Object.values(run.occurrences).map(o => ({ id: o.id, name: o.name, status: o.status }))
  };
}

export function endEarly(run, ctx, cmd, events) {
  if (run.status === "resolved") fail("closed", "Already resolved.");
  const e = run.def.endings.find(x => x.id === cmd.endingId);
  if (!e) fail("unknown", "Unknown ending.");
  for (const aid of cmd.fire ?? []) {
    const a = findAction(run.def, aid);
    if (!a || run.deadlineFired[aid]) continue;
    run.deadlineFired[aid] = run.round;
    applyEffects(run, ctx, a.unresolved?.effects ?? [], { action: a, check: null, tier: null, leadPid: null, events, source: { kind: "endEarly", actionId: aid, round: run.round } });
  }
  occ.drainPendingThen(run, ctx, applyEffects, findAction);
  resolveRun(run, ctx, e, events, { early: true, fired: cmd.fire ?? [] });
  return { ending: e.id };
}

export function chooseEnding(run, ctx, cmd, events) {
  if (!run.pendingChoice) fail("state", "No ending choice is pending.");
  if (!run.pendingChoice.candidates.includes(cmd.endingId)) fail("choice", "Choose one of the tied endings.");
  const e = run.def.endings.find(x => x.id === cmd.endingId);
  run.pendingChoice = null;
  resolveRun(run, ctx, e, events, { chosen: true });
  return { ending: e.id };
}

export function resolveRun(run, ctx, ending, events, extra = {}) {
  run.status = "resolved";
  run.phase = "resolution";
  run.ending = { id: ending.id, name: ending.name, kind: ending.kind, playerText: ending.playerText, gmText: ending.gmText, extras: resolveVariants(run, ending), ...extra };
  applyEffects(run, ctx, ending.effects ?? [], { action: null, check: null, tier: null, leadPid: null, events, source: { kind: "ending", endingId: ending.id } });
  // unused challenge dice expire at resolution unless carried forward
  for (const a of run.awards) if (a.status === "active" && !a.carryForward) { a.status = "expired"; a.expiredBy = "resolution"; }
  // release anything still reserved on unsettled checks
  for (const c of Object.values(run.checks)) if (["declared", "contested"].includes(c.status) && c.type !== "save") c.status = "cancelled";
  for (const o of Object.values(run.occurrences)) if (o.status === "scheduled" && o.timing.kind === "afterChallenge") occ.activate(run, ctx, o);
  log(run, ctx, "run.resolved", { ending: ending.id, name: ending.name }, { gmOnly: false });
  events?.push({ kind: "resolved", public: true, gm: true });
}

/** Conditional ending lines, e.g. "the lookout testifies" if he was rescued. */
function resolveVariants(run, ending) {
  return (ending.variants ?? []).filter(v => evaluate(v.when, run)).map(v => ({ id: v.id ?? null, playerText: v.playerText ?? "", gmText: v.gmText ?? "", visibility: v.visibility ?? "public" }));
}

export { describe };
