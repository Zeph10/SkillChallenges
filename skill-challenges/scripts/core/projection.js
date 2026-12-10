/**
 * Visibility projections. The player interface and the GM's player-view preview both call `projectForPC`, so the
 * preview is exactly what the player receives. Nothing hidden is ever copied into a projection.
 */
import { findAction, allActions } from "./schema.js";
import { effectiveBands, tierLabel } from "./tiers.js";
import { knows, dcKey, approachRevealKey, learned } from "./knowledge.js";
import { actionAvailability, hasMain, hasAid, usableApproaches, availableOf, preselectAbility, canSee, inWindow } from "./engine.js";
import { blockers, rulingsFor } from "./roundclose.js";
import { describe, evaluate } from "./criteria.js";
import { levelText } from "./states.js";
import { NEUTRAL_ACK } from "./engine.js";

const CHECK_OPEN = ["declared", "contested", "frozen", "rolled", "held"];

function vis(run, action, field) {
  return action?.visibility?.[field] ?? run.def.defaults.visibility[field];
}

function approachLabel(ap, labels) {
  if (ap.label) return ap.label;
  if (ap.kind === "skill") return labels?.skills?.[ap.key] ?? ap.key;
  if (ap.kind === "tool") return labels?.tools?.[ap.key] ?? ap.key;
  return labels?.abilities?.[ap.key] ?? ap.key;
}

function visibleTrack(run, t, pid) {
  return t.visibility === "public" || knows(run, pid, `track:${t.id}`);
}

/** Can this PC see that a check exists at all? Blind/private rolls stay off the public board. */
function checkVisibleTo(run, check, pid) {
  if (check.type === "save") {
    const o = run.occurrences[check.occurrenceId];
    if (check.pid === pid) return o?.visibility !== "gm";
    return check.visibility === "public" && o?.visibility === "public";
  }
  if (!canSee(run, pid, check)) return false;
  const action = findAction(run.def, check.actionId);
  return !action?.hidden || knows(run, pid, `action:${action.id}`) || check.pid === pid;
}

function projectCheck(run, check, pid, labels) {
  const action = findAction(run.def, check.actionId);
  const ap = action?.approaches.find(a => a.id === check.approachId);
  const blindToMe = check.visibility === "blind";
  const showTier = vis(run, action, "tierName") === "public";
  const r = check.result;
  const out = {
    id: check.id,
    type: check.type,
    pid: check.pid,
    leadName: run.participants[check.pid]?.name,
    actionId: action?.id ?? null,
    actionName: action ? action.name : (run.occurrences[check.occurrenceId]?.name ?? "Saving throw"),
    approach: ap ? (!ap.hidden || knows(run, pid, approachRevealKey(action.id, ap.id)) || check.pid === pid ? approachLabel(ap, labels) : "an unusual approach") : null,
    approachId: check.pid === pid ? check.approachId : null,
    ability: check.ability,
    status: check.status,
    mine: check.pid === pid,
    via: check.via ?? null,
    needsReconfirm: check.pid === pid ? check.needsReconfirm : false,
    notices: check.pid === pid ? check.notices.filter(n => !n.acknowledged).map(n => n.text) : [],
    aid: check.aid.filter(a => a.status !== "released" || a.pid === pid).map(a => ({
      pid: a.pid, name: run.participants[a.pid]?.name, kind: a.kind, status: a.status,
      face: blindToMe ? null : a.face, contribution: blindToMe ? null : a.contribution,
      releaseReason: a.pid === pid || check.pid === pid ? a.releaseReason ?? null : null,
      changedTier: blindToMe ? null : a.changedTier ?? false
    })),
    benefits: check.benefits.filter(d => d.status !== "released").map(d => ({ count: d.count, status: d.status, pool: d.pool, faces: blindToMe ? null : d.faces })),
    banes: check.banes.filter(d => d.status !== "released").map(d => ({ count: d.count, status: d.status, faces: blindToMe ? null : d.faces })),
    advantageElected: check.pid === pid ? !!check.advantage : undefined,
    saveDC: check.type === "save" && run.occurrences[check.occurrenceId]?.visibility !== "gm" ? check.saveDC : undefined,
    result: r && !blindToMe ? {
      nativeTotal: r.nativeTotal,
      d20: r.d20,
      contributions: r.contributions.map(c => ({ kind: c.kind, name: c.pid ? run.participants[c.pid]?.name : null, aidKind: c.aidKind ?? null, face: c.face ?? null, faces: c.faces ?? null, value: c.value })),
      total: r.total,
      tier: ["complete"].includes(check.status) && showTier ? r.tier : null,
      tierLabel: check.status === "complete" && showTier && r.tier ? tierLabel(run.def, r.tier) : null,
      outcomeText: check.status === "complete" && action ? (action.outcomes?.[r.tier]?.text ?? "") : null,
      source: r.source
    } : (r && blindToMe ? { pending: true } : null),
    held: check.status === "held",
    contestedWith: check.status === "contested" ? Object.values(run.checks).filter(c => c.id !== check.id && c.actionId === check.actionId && c.status === "contested").map(c => run.participants[c.pid]?.name) : null,
    supersededBy: check.supersededBy ? run.participants[run.checks[check.supersededBy]?.pid]?.name : null
  };
  return out;
}

function projectAction(run, ctx, action, pid, labels) {
  const st = run.actions[action.id];
  const avail0 = actionAvailability(run, action.id);
  const whoOk = !action.who || evaluate(action.who, run, { pid });
  const avail = avail0.ok && !whoOk ? { ok: false, reason: "Not for you right now" } : avail0;
  const approaches = usableApproaches(run, action, pid).map(ap => {
    const { bands } = effectiveBands(run.def, action, ap);
    const knownBands = bands.filter(b => b.min !== null).map(b => ({ key: b.key, label: b.label, dc: knows(run, pid, dcKey(action.id, ap.id, b.key)) ? b.min : null }));
    return {
      id: ap.id, kind: ap.kind, key: ap.key, label: approachLabel(ap, labels),
      abilities: ap.abilities?.length ? ap.abilities : [ctx.nativeAbility(ap)],
      preselected: preselectAbility(run, ctx, pid, ap),
      proficiency: ctx.prof(pid, ap, preselectAbility(run, ctx, pid, ap)),
      dcs: knownBands
    };
  });
  const open = Object.values(run.checks).filter(c => c.actionId === action.id && c.round === run.round && CHECK_OPEN.includes(c.status) && checkVisibleTo(run, c, pid));
  const attempts = st.attempts.filter(a => {
    const c = run.checks[a.checkId];
    return c ? checkVisibleTo(run, c, pid) : true;
  }).map(a => ({ pid: a.pid, name: run.participants[a.pid]?.name, round: a.round, tierLabel: vis(run, action, "tierName") === "public" ? tierLabel(run.def, a.tier) : null, total: run.checks[a.checkId]?.visibility === "blind" ? null : a.total }));
  const group = Object.values(run.groups).find(g => g.actionId === action.id && g.round === run.round);
  return {
    id: action.id,
    name: action.name,
    description: action.description,
    category: action.category,
    required: action.required,
    passable: action.passable,
    deadline: action.deadline,
    stage: action.stages > 1 ? { current: st.stage, of: action.stages } : null,
    resolved: st.resolved,
    expired: st.expired,
    available: avail.ok,
    reason: avail.ok ? null : avail.reason,
    approaches,
    claimedBy: open.map(c => ({ pid: c.pid, name: run.participants[c.pid]?.name, status: c.status })),
    attempts,
    group: action.group ? {
      spec: { qualify: action.group.qualify.map(t => tierLabel(run.def, t)), count: action.group.count ?? null, percent: action.group.percent ?? null },
      id: group?.id ?? null,
      roster: group ? group.roster.map(p => ({ pid: p, name: run.participants[p]?.name, excused: group.excused.includes(p), done: group.completed.includes(p) })) : null,
      owed: group ? group.roster.filter(p => !group.excused.includes(p) && !group.completed.includes(p)).length : null,
      status: group?.status ?? null,
      outcome: group?.outcome ? { tierLabel: tierLabel(run.def, group.outcome.tier), qualifying: group.outcome.qualifying, needed: group.outcome.needed, of: group.outcome.of } : null
    } : null
  };
}

function visibleOccurrence(run, o, pid) {
  if (o.visibility === "public") return true;
  if (o.visibility === "private") return o.targets.some(t => t.pid === pid) || knows(run, pid, `occ:${o.id}`);
  return knows(run, pid, `occ:${o.id}`);
}

function logVisible(run, entry, pid) {
  if (entry.audience) return entry.audience.pids?.includes(pid);
  return !entry.gmOnly;
}

/**
 * Everything one PC may know. `labels` maps skill/tool/ability keys to display names (Foundry layer supplies them).
 */
export function projectForPC(run, ctx, pid, { labels = {} } = {}) {
  const me = run.participants[pid];
  if (!me) return null;
  const actions = allActions(run.def)
    .filter(a => (a.category === "preparation") === (run.phase === "preparation") || run.phase === "resolution" || a.category !== "preparation")
    .filter(a => !a.hidden || knows(run, pid, `action:${a.id}`))
    .filter(a => !a.addedLive || a.addedLive.scope === "run" || a.addedLive.pid === pid)
    .map(a => projectAction(run, ctx, a, pid, labels));
  const checks = Object.values(run.checks).filter(c => checkVisibleTo(run, c, pid) && (CHECK_OPEN.includes(c.status) || c.round === run.round || c.type === "save")).map(c => projectCheck(run, c, pid, labels));
  const clues = learned(run, pid).filter(k => k.startsWith("text:")).map(k => {
    const t = run.def.texts.find(x => x.id === k.slice(5));
    const prov = run.knowledge[pid]?.[k]?.provenance ?? [];
    return t ? { key: k, title: t.title ?? "Clue", text: t.text, from: prov.map(p => p.source) } : null;
  }).filter(Boolean);
  const learnedDCs = learned(run, pid).filter(k => k.startsWith("dc:") || k.startsWith("approach:")).map(k => ({ key: k, label: describeKey(run, k, labels) }));
  const ending = run.ending ? {
    name: run.ending.name,
    playerText: run.ending.playerText,
    extras: (run.ending.extras ?? []).filter(x => x.visibility === "public").map(x => x.playerText)
  } : null;
  // rounds at a glance: only actions this PC can see, deadlines marked
  const visibleIds = new Set(actions.map(a => a.id));
  const roundsShown = run.def.rounds.openEnded ? Math.max(run.round + 1, 3) : run.def.rounds.count;
  const timeline = Array.from({ length: roundsShown }, (_, i) => i + 1).map(r => ({
    round: r,
    current: run.round === r && !["preparation", "resolution"].includes(run.phase),
    past: run.round > r,
    items: allActions(run.def).filter(a => a.category !== "preparation" && visibleIds.has(a.id) && inWindow(a, r)).map(a => ({ name: a.name, deadline: a.deadline === r, resolved: !!run.actions[a.id]?.resolved }))
  }));
  return {
    runId: run.id,
    seq: run.seq,
    name: run.name,
    status: run.status,
    phase: run.phase,
    round: run.round,
    roundCount: run.def.rounds.openEnded ? null : run.def.rounds.count,
    timeline,
    situation: run.def.description,
    phaseText: run.phase === "preparation" ? run.def.phases.preparation.text : run.phase === "consequences" ? run.def.phases.consequences.text : run.phase === "resolution" ? run.def.phases.resolution.text : (run.def.phases.roundText?.[run.round] ?? run.def.phases.actions.text),
    me: { pid, name: me.name, actorUuid: me.actorUuid, tokenUuids: [...(me.tokenUuids ?? [])], allow: { ...me.allow }, canAct: hasMain(run, pid), canAid: hasAid(run, pid), readiness: me.readiness, condition: me.condition, eligible: me.eligible },
    party: run.order.map(p => {
      const x = run.participants[p];
      return { pid: p, name: x.name, canAct: hasMain(run, p), canAid: hasAid(run, p), readiness: x.readiness, condition: x.condition };
    }),
    actions,
    checks,
    tracks: run.def.tracks.filter(t => visibleTrack(run, t, pid)).map(t => ({ id: t.id, name: t.name, value: run.tracks[t.id], min: t.min, max: t.max })),
    items: run.items.filter(i => !i.lost && (i.visibility !== "gm") && (i.owner === "party" || i.owner === pid)).map(i => ({ name: i.name, owner: i.owner === "party" ? "party" : me.name })),
    resources: Object.fromEntries(Object.entries(run.resources).filter(([k]) => !(run.def.hiddenResources ?? []).includes(k))),
    awards: run.awards.filter(a => a.status === "active" && (a.owner === pid || a.owner === "party") && a.kind !== "bane")
      .map(a => ({ id: a.id, kind: a.kind, owner: a.owner === "party" ? "party" : "mine", remaining: availableOf(run, a), source: a.sourceVisibility === "gm" ? "a hidden source" : a.source, carryForward: a.carryForward, scope: a.scope ? { actionName: findAction(run.def, a.scope.actionId)?.name ?? null } : null })),
    personalBanes: run.awards.filter(a => a.status === "active" && a.kind === "bane" && a.owner === pid && a.sourceVisibility !== "gm").map(a => ({ id: a.id, remaining: availableOf(run, a) })),
    proposals: Object.values(run.proposals).filter(p => p.pid === pid).map(p => ({
      id: p.id, kind: p.kind, text: p.text, status: p.status,
      // identical acknowledgment for matching and novel proposals until the GM rules
      message: p.status === "pending" ? NEUTRAL_ACK : p.status === "declined" ? (p.ruling?.reason || "Declined.") : "Approved.",
      approachId: p.status === "accepted" ? p.ruling?.approachId ?? null : null,
      actionId: p.status === "accepted" ? (p.ruling?.actionId ?? p.actionId) : null
    })),
    costs: Object.values(run.costs).filter(c => c.status === "offered" && c.decider === pid).map(c => ({ id: c.id, label: c.label, text: run.def.consequences.find(x => x.id === c.consequence)?.playerText ?? c.label })),
    saves: Object.values(run.occurrences).filter(o => o.saves[pid]?.status === "pending" && o.visibility !== "gm").map(o => {
      const check = run.checks[o.saves[pid].checkId];
      const used = (check?.benefits ?? []).filter(d => ["reserved", "held"].includes(d.status)).map(d => run.awards.find(a => a.id === d.awardId)).filter(Boolean);
      const bonuses = run.awards.filter(a => a.kind === "benefit" && a.status === "active" && availableOf(run, a) > 0 && (a.owner === "party" || a.owner === pid) && a.eligible?.check === false && !a.scope && !used.includes(a)).map(a => ({ awardId: a.id, name: a.name ?? a.source }));
      return { occurrenceId: o.id, checkId: o.saves[pid].checkId, name: o.name, ability: o.save.ability, dc: o.save.dc, text: o.playerText, bonuses, used: used.map(a => a.name ?? a.source) };
    }),
    conditions: (run.def.states ?? []).flatMap(s => s.visibility === "gm" ? [] : (s.visibility === "party" ? run.order : [pid]).map(p => {
      const n = run.states?.[p]?.[s.id] ?? 0;
      return { pid: p, name: run.participants[p]?.name, mine: p === pid, state: s.id, label: s.name, value: n, max: s.max, text: levelText(s, n) };
    })).filter(c => c.mine || c.value > 0),
    consequences: Object.values(run.occurrences).filter(o => visibleOccurrence(run, o, pid)).map(o => ({ id: o.id, name: o.name, text: o.playerText, status: o.status })),
    clues,
    learned: learnedDCs,
    ending,
    blockedNotice: run.blocked ? "The GM is ruling on how the party proceeds." : null,
    log: run.log.filter(e => logVisible(run, e, pid)).slice(-40).map(e => ({ seq: e.seq, type: e.type, round: e.round, text: logText(run, e, pid, labels) })).filter(e => e.text)
  };
}

export function describeKey(run, key, labels = {}) {
  const [kind, a, b, c] = key.split(":");
  const action = findAction(run.def, a);
  if (kind === "dc") {
    const ap = action?.approaches.find(x => x.id === b);
    const { bands } = effectiveBands(run.def, action, ap);
    const band = bands.find(x => x.key === c);
    return `${action?.name}: ${approachLabel(ap, labels)} ${band?.label ?? c} DC ${band?.min}`;
  }
  if (kind === "approach") {
    const ap = action?.approaches.find(x => x.id === b);
    return `${action?.name}: you could use ${approachLabel(ap, labels)}`;
  }
  if (kind === "action") return `${action?.name ?? a}`;
  if (kind === "text") return run.def.texts.find(t => t.id === a)?.title ?? "Clue";
  return key;
}

function logText(run, e, pid, labels) {
  const n = p => run.participants[p]?.name ?? p;
  const d = e.data ?? {};
  switch (e.type) {
    case "run.started": return "The challenge begins.";
    case "round.opened": return `Round ${d.round} begins.`;
    case "phase.consequences": return "Consequences are being resolved.";
    case "pc.pass": return `${n(d.pid)} passes.`;
    case "check.complete": {
      const c = run.checks[d.checkId];
      if (!c || c.visibility === "blind" && c.pid === pid) return null;
      const a = findAction(run.def, d.actionId);
      const showTier = vis(run, a, "tierName") === "public";
      return `${n(d.pid)}: ${a?.name} — ${d.total}${showTier ? ` (${tierLabel(run.def, d.tier)})` : ""}`;
    }
    case "group.complete": return `Group action finished: ${d.qualifying}/${d.needed} needed.`;
    case "effect.resolve": return `${findAction(run.def, d.actionId)?.name} resolved.`;
    case "effect.item": return `Gained ${d.name}.`;
    case "effect.text": return d.text;
    case "run.resolved": return `The challenge ends: ${d.name}.`;
    case "run.paused": case "run.pausedForCombat": return "The challenge is paused.";
    case "run.resumed": return "The challenge resumes.";
    case "knowledge.shared": return d.from === pid ? `You shared something with ${d.to.map(n).join(", ")}.` : `${n(d.from)} shared something with you.`;
    case "fallback.applied": return `The party takes another way: ${d.name}.`;
    default: return null;
  }
}

/** GM view: the whole record plus derived facts and every request awaiting a ruling. */
export function projectForGM(run, ctx, { labels = {} } = {}) {
  const pendingGM = [];
  for (const c of Object.values(run.checks)) {
    if (c.status === "contested") pendingGM.push({ kind: "contest", checkId: c.id, actionId: c.actionId, pid: c.pid });
    if (c.status === "held") pendingGM.push({ kind: "held", checkId: c.id, pid: c.pid });
  }
  if (run.pendingPoolConflict) pendingGM.push({ kind: "poolConflict", ...run.pendingPoolConflict });
  for (const p of Object.values(run.proposals)) if (p.status === "pending") pendingGM.push({ kind: "proposal", proposalId: p.id, pid: p.pid, matchesHidden: p.matchesHidden });
  for (const c of Object.values(run.costs)) if (c.status === "offered" && c.decider === "gm") pendingGM.push({ kind: "partyCost", costId: c.id });
  for (const c of Object.values(run.costs)) if (c.status === "unmet") pendingGM.push({ kind: "unmetCost", costId: c.id });
  for (const o of Object.values(run.occurrences)) {
    if (o.status === "awaiting-targets") pendingGM.push({ kind: "targets", occurrenceId: o.id });
    if (o.status === "awaiting-confirmation") pendingGM.push({ kind: "confirm", occurrenceId: o.id });
    if (o.status === "awaiting-saves") pendingGM.push({ kind: "saves", occurrenceId: o.id, pending: Object.entries(o.saves).filter(([, s]) => s.status !== "done").map(([p]) => p) });
    if (o.status === "unmet") pendingGM.push({ kind: "unmetLoss", occurrenceId: o.id });
    if (o.needsReconciliation || Object.values(o.deliveries).some(d => ["uncertain"].includes(d.status))) pendingGM.push({ kind: "reconcile", occurrenceId: o.id });
  }
  for (const g of Object.values(run.groups)) if (g.status === "needs-gm") pendingGM.push({ kind: "groupAdjudication", groupId: g.id });
  if (run.pendingChoice) pendingGM.push({ kind: "chooseEnding", ...run.pendingChoice });
  if (run.pendingCycle) pendingGM.push({ kind: "cycle", ...run.pendingCycle });
  for (const r of run.reminders) if (r.status === "open") pendingGM.push({ kind: "reminder", reminderId: r.id, challenge: r.challenge, adjustment: r.adjustment });
  return {
    run,
    blockers: ["actions", "consequences"].includes(run.phase) ? blockers(run) : [],
    rulings: rulingsFor(run),
    availability: Object.fromEntries(allActions(run.def).map(a => [a.id, actionAvailability(run, a.id)])),
    who: run.order.map(p => ({ pid: p, name: run.participants[p].name, canAct: hasMain(run, p), canAid: hasAid(run, p), readiness: run.participants[p].readiness, condition: run.participants[p].condition, eligible: run.participants[p].eligible })),
    stillToAct: run.order.filter(p => hasMain(run, p) && run.participants[p].readiness !== "passed").length,
    pendingGM,
    endings: run.def.endings.map(e => ({ id: e.id, name: e.name, priority: e.priority, when: describe(e.when, run.def) }))
  };
}
