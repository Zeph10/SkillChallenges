/**
 * Consequence occurrences: a consequence that has been earned. Each occurrence has a unique ID, a snapshot of its
 * targets, and one delivery record per target change or spawned creature. Creating an occurrence never changes the
 * world; only GM-confirmed deliveries do, and each delivery is applied at most once.
 */
import { fail, clone, sum } from "./util.js";

function logOcc(run, ctx, type, data, o) {
  run.seq += 1;
  run.log.push({
    seq: run.seq, at: ctx.now(), type: `occ.${type}`, data: { occurrenceId: o?.id, ...data },
    gmOnly: !o || o.visibility === "gm", audience: o?.visibility === "private" ? { pids: o.targets.map(t => t.pid), gm: true } : null,
    round: run.round, phase: run.phase
  });
}

function resolveTargets(run, spec, info) {
  const lead = info?.leadPid ?? info?.check?.pid ?? null;
  const snap = pid => ({ pid, name: run.participants[pid]?.name ?? pid, actorUuid: run.participants[pid]?.actorUuid ?? null });
  switch (spec) {
    case "lead": return lead ? [snap(lead)] : [];
    case "party": return run.order.filter(p => run.participants[p].eligible).map(snap);
    case "helpers": return (info?.check?.aid ?? []).filter(a => a.status === "committed").map(a => snap(a.pid));
    case "encounter": return [];
    default:
      if (Array.isArray(spec)) return spec.map(snap);
      return [];
  }
}

function normalizeTiming(t) {
  if (!t || t === "immediate") return { kind: "immediate" };
  if (t === "roundClose") return { kind: "roundClose" };
  if (t === "afterChallenge") return { kind: "afterChallenge" };
  if (t === "encounter") return { kind: "encounter" };
  if (typeof t === "object" && t.round != null) return { kind: "round", round: Number(t.round) };
  return { kind: "immediate" };
}

/** Queue an occurrence. The idempotency key prevents duplicates on replay or repeated previews. */
export function queue(run, ctx, consId, { source = {}, info = null, targets, timing, key, onPaid = null, awaitTargets = null, pickLabel = null } = {}) {
  const cons = run.def.consequences.find(c => c.id === consId);
  if (!cons) fail("unknown", `Unknown consequence ${consId}.`);
  const idemKey = key ?? `${consId}|${source.kind ?? ""}|${source.checkId ?? source.actionId ?? source.triggerId ?? ""}|${source.costId ?? ""}|r${source.round ?? run.round}`;
  const existing = Object.values(run.occurrences).find(o => o.key === idemKey);
  if (existing) return existing;
  // authored repeat limits: once per challenge, once per round, once per deadline round
  const live = Object.values(run.occurrences).filter(o => o.consequenceId === cons.id && !["waived", "superseded"].includes(o.status));
  if (cons.repeat === "once" && live.length) return live[0];
  if ((cons.repeat === "perRound" || cons.repeat === "deadline") && live.some(o => o.earnedRound === run.round)) return live.find(o => o.earnedRound === run.round);
  if (cons.limit != null && live.length >= cons.limit) return live[live.length - 1];
  const tm = normalizeTiming(timing ?? cons.timing);
  const o = {
    id: ctx.idGen("occ"),
    key: idemKey,
    consequenceId: cons.id,
    name: cons.name,
    playerText: cons.playerText,
    gmText: cons.gmText,
    visibility: cons.visibility,
    timing: tm,
    dueRound: tm.kind === "roundClose" ? run.round : tm.kind === "round" ? tm.round : null,
    earnedRound: run.round,
    source: clone(source),
    targets: resolveTargets(run, targets ?? cons.targets, info),
    save: cons.save ? clone(cons.save) : null,
    damage: cons.damage ? clone(cons.damage) : null,
    conditions: clone(cons.conditions ?? []),
    stacking: cons.stacking,
    enemies: cons.enemies ? clone(cons.enemies) : null,
    buff: cons.buff ? clone(cons.buff) : null,
    narrative: cons.narrative,
    requireActualLoss: !!cons.requireActualLoss,
    encounter: cons.encounter ?? (tm.kind === "encounter" ? cons.enemies?.encounter ?? null : null),
    binding: null,
    saves: {},
    damageRoll: null,
    deliveries: {},
    status: "scheduled",
    onPaid,
    createdAt: ctx.now(),
    history: []
  };
  run.occurrences[o.id] = o;
  logOcc(run, ctx, "queued", { name: o.name, timing: tm.kind, targets: o.targets.map(t => t.pid) }, o);
  if (awaitTargets) { o.status = "awaiting-targets"; o.pick = awaitTargets; o.pickLabel = pickLabel; logOcc(run, ctx, "awaitingTargets", { count: awaitTargets }, o); }
  else if (tm.kind === "immediate") activate(run, ctx, o);
  else if (tm.kind === "encounter") o.status = "pending";
  return o;
}

/** GM picks who an opening hazard targets, then saves are requested. */
export function chooseTargets(run, ctx, cmd) {
  const o = run.occurrences[cmd.occurrenceId];
  if (!o) fail("unknown", "Unknown consequence.");
  if (o.status !== "awaiting-targets") fail("state", "Targets are already chosen.");
  const pids = [...new Set(cmd.pids ?? [])].filter(p => run.participants[p]);
  if (!pids.length) fail("targets", "Choose at least one character.");
  o.targets = pids.map(pid => ({ pid, name: run.participants[pid].name, actorUuid: run.participants[pid].actorUuid ?? null }));
  o.status = "scheduled";
  logOcc(run, ctx, "targetsChosen", { targets: pids }, o);
  activate(run, ctx, o);
  return { targets: pids };
}

/** Due now: request saves, or plan directly. */
export function activate(run, ctx, o) {
  if (!["scheduled", "pending"].includes(o.status)) return;
  if (o.save && o.targets.length) {
    o.status = "awaiting-saves";
    for (const t of o.targets) {
      const id = ctx.idGen("sav");
      run.checks[id] = {
        id, type: "save", actionId: null, pid: t.pid, actorUuid: t.actorUuid, approachId: null, ability: o.save.ability,
        saveDC: o.save.dc, occurrenceId: o.id, round: run.round, phase: run.phase, status: "declared",
        visibility: o.visibility === "public" ? "public" : "private",
        aid: [], benefits: [], banes: [], advantage: null, needsReconfirm: false, notices: [], frozen: null, result: null, groupId: null
      };
      o.saves[t.pid] = { checkId: id, status: "pending", total: null, success: null };
    }
    logOcc(run, ctx, "awaitingSaves", { ability: o.save.ability }, o);
  } else {
    buildPlan(run, ctx, o, {});
  }
}

export function requestSaveRoll(run, ctx, cmd, { canControl }) {
  const o = run.occurrences[cmd.occurrenceId];
  if (!o) fail("unknown", "Unknown consequence.");
  const s = o.saves[cmd.pid];
  if (!s) fail("unknown", "No save requested for that character.");
  if (!canControl(run, cmd.user, cmd.pid)) fail("permission", "You do not control that character.");
  return { checkId: s.checkId };
}

/** Convenience path: submit a save total directly (fixed test totals, GM for an NPC or absent player). */
export function submitSave(run, ctx, cmd, events, { canControl, finalizeCheck }) {
  const o = run.occurrences[cmd.occurrenceId];
  if (!o) fail("unknown", "Unknown consequence.");
  const s = o.saves[cmd.pid];
  if (!s) fail("unknown", "No save requested for that character.");
  if (!canControl(run, cmd.user, cmd.pid)) fail("permission", "You do not control that character.");
  if (s.status !== "pending") return { duplicate: true, success: s.success };
  const check = run.checks[s.checkId];
  if (check.status === "declared") {
    check.status = "frozen";
    check.frozen = { at: ctx.now(), benefits: check.benefits.filter(d => d.status === "reserved"), banes: check.banes.filter(d => d.status === "reserved"), aid: [] };
  }
  const contributions = [];
  let bi = 0, ni = 0;
  for (const d of check.benefits.filter(x => x.status === "reserved")) {
    d.faces = Array.from({ length: d.count }, () => cmd.faces?.benefit?.[bi++] ?? ctx.d4());
    contributions.push({ kind: "benefit", awardId: d.awardId, faces: d.faces, value: sum(d.faces) });
  }
  for (const d of check.banes.filter(x => x.status === "reserved")) {
    d.faces = Array.from({ length: d.count }, () => cmd.faces?.bane?.[ni++] ?? ctx.d4());
    contributions.push({ kind: "bane", awardId: d.awardId, faces: d.faces, value: -sum(d.faces) });
  }
  const challengeSum = sum(contributions.map(c => c.value));
  check.result = { nativeTotal: Number(cmd.nativeTotal), d20: cmd.d20 ?? null, source: cmd.source ?? "native", messageId: cmd.messageId ?? null, contributions, challengeSum, total: Number(cmd.nativeTotal) + challengeSum, tier: null, at: ctx.now() };
  check.status = "rolled";
  return finalizeCheck(run, check, ctx, events);
}

export function finalizeSave(run, check, ctx, events) {
  const o = run.occurrences[check.occurrenceId];
  const success = check.result.total >= check.saveDC;
  check.status = "complete";
  check.result.tier = success ? "success" : "failure";
  for (const d of [...check.benefits, ...check.banes].filter(x => x.status === "reserved")) {
    d.status = "spent";
    const aw = run.awards.find(w => w.id === d.awardId);
    aw.spent += d.count;
    if (aw.spent >= aw.count) aw.status = "spent";
  }
  o.saves[check.pid] = { checkId: check.id, status: "done", total: check.result.total, success };
  logOcc(run, ctx, "save", { pid: check.pid, total: check.result.total, success }, o);
  events?.push({ kind: "saveDone", gm: true, pids: [check.pid], occurrenceId: o.id });
  if (Object.values(o.saves).every(s => s.status === "done")) buildPlan(run, ctx, o, {});
  return { success, total: check.result.total };
}

/** Build per-target delivery records. Area hazards default to one shared damage roll. */
export function buildPlan(run, ctx, o, { damage = null } = {}) {
  const deliveries = {};
  let shared = null;
  if (o.damage) {
    const separate = o.damage.shared === false;
    // no roll is needed when every target saved against an all-or-nothing effect
    const anyTakes = o.targets.some(t => !(o.save && o.saves[t.pid]?.success && (o.save.onSuccess ?? "none") === "none"));
    if (!anyTakes) {
      o.damageRoll = { shared: null, per: {}, skipped: "every target saved" };
    }
  }
  if (o.damage && !o.damageRoll?.skipped) {
    const separate = o.damage.shared === false;
    if (!separate) shared = damage?.shared ?? o.damageRoll?.shared ?? ctx.rollFormula(o.damage.formula).total;
    o.damageRoll = { shared: separate ? null : shared, per: {} };
    for (const t of o.targets) {
      const base = separate ? (damage?.per?.[t.pid] ?? o.damageRoll.per[t.pid] ?? ctx.rollFormula(o.damage.formula).total) : shared;
      if (separate) o.damageRoll.per[t.pid] = base;
      const s = o.saves[t.pid];
      let value = base;
      if (o.save && s?.success) {
        const mode = o.save.onSuccess ?? "none";
        value = mode === "half" ? Math.floor(base / 2) : mode === "full" ? base : 0;
      }
      deliveries[`${t.pid}:damage`] = { id: `${t.pid}:damage`, kind: "damage", pid: t.pid, actorUuid: t.actorUuid, label: `${t.name}: ${value} ${o.damage.type ?? ""} damage`.trim(), value, type: o.damage.type ?? null, rolled: base, status: "planned" };
    }
  }
  for (const t of o.targets) {
    const s = o.saves[t.pid];
    const failed = !o.save || !s?.success;
    if (failed) for (const c of o.conditions) {
      deliveries[`${t.pid}:cond:${c.status}`] = { id: `${t.pid}:cond:${c.status}`, kind: "condition", pid: t.pid, actorUuid: t.actorUuid, status: "planned", condition: c.status, rounds: c.rounds ?? null, stacking: o.stacking, label: `${t.name}: ${c.status}` };
    }
    if (o.buff && failed) deliveries[`${t.pid}:buff`] = { id: `${t.pid}:buff`, kind: "buff", pid: t.pid, actorUuid: t.actorUuid, status: "planned", buff: o.buff, stacking: o.stacking, label: `${t.name}: ${o.buff.name}` };
  }
  if (o.enemies && o.timing.kind !== "encounter" || (o.enemies && o.binding)) {
    for (let n = 1; n <= Number(o.enemies.count ?? 1); n++) {
      deliveries[`spawn:${n}`] = { id: `spawn:${n}`, kind: "spawn", slot: n, actorUuid: o.enemies.actorUuid ?? null, actorName: o.enemies.actorName ?? null, status: "planned", label: `${o.enemies.actorName ?? "Enemy"} ${n}` };
    }
  }
  if (o.enemies?.buff && o.binding) {
    deliveries["enemybuff"] = { id: "enemybuff", kind: "enemyBuff", status: "planned", buff: o.enemies.buff, filter: o.enemies.filter ?? null, label: `Enemy buff: ${o.enemies.buff.name}` };
  }
  if (o.narrative && !Object.keys(deliveries).length) deliveries["narrative"] = { id: "narrative", kind: "narrative", status: "planned", label: o.narrative };
  if (!Object.keys(deliveries).length) deliveries["none"] = { id: "none", kind: "none", status: "planned", label: o.save ? "No effect: every target saved." : "No mechanical effect." };
  // keep any delivery already applied
  for (const [k, d] of Object.entries(o.deliveries)) if (["applied", "applying", "uncertain"].includes(d.status)) deliveries[k] = d;
  o.deliveries = deliveries;
  o.status = "awaiting-confirmation";
  logOcc(run, ctx, "planned", { deliveries: Object.keys(deliveries) }, o);
}

export function prepareApplication(run, ctx, cmd) {
  const o = run.occurrences[cmd.occurrenceId];
  if (!o) fail("unknown", "Unknown consequence.");
  if (["scheduled", "pending"].includes(o.status) && cmd.force) activate(run, ctx, o);
  if (o.status === "awaiting-saves") fail("saves", "Saves are still outstanding.", { pending: Object.entries(o.saves).filter(([, s]) => s.status !== "done").map(([p]) => p) });
  if (o.status === "awaiting-confirmation" && (cmd.damage || cmd.reroll)) buildPlan(run, ctx, o, { damage: cmd.damage ?? null });
  return planView(run, o);
}

export function planView(run, o) {
  return {
    occurrenceId: o.id,
    name: o.name,
    status: o.status,
    saves: Object.fromEntries(Object.entries(o.saves).map(([p, s]) => [p, { total: s.total, success: s.success, status: s.status }])),
    damageRoll: o.damageRoll,
    deliveries: Object.values(o.deliveries).map(d => ({ ...d })),
    binding: o.binding,
    targets: o.targets
  };
}

/**
 * GM confirmation. Returns only operations not yet applied or in flight, so a second click, a second GM or a
 * reopened board cannot duplicate anything.
 */
export function confirmApplication(run, ctx, cmd, events) {
  const o = run.occurrences[cmd.occurrenceId];
  if (!o) fail("unknown", "Unknown consequence.");
  if (!["awaiting-confirmation", "partially-applied", "applying"].includes(o.status)) {
    if (o.status === "applied") return { operations: [], alreadyApplied: true };
    fail("state", `This consequence is ${o.status}.`);
  }
  const selected = cmd.deliveries ? new Set(cmd.deliveries) : null;
  const opId = cmd.opId ?? ctx.idGen("op");
  const operations = [];
  for (const d of Object.values(o.deliveries)) {
    if (selected && !selected.has(d.id)) continue;
    if (d.status !== "planned") continue;
    d.status = "applying";
    d.opId = opId;
    operations.push({ occurrenceId: o.id, deliveryId: d.id, opId, ...clone(d), sourceName: o.name });
  }
  if (operations.length) o.status = "applying";
  logOcc(run, ctx, "confirmed", { operations: operations.map(x => x.deliveryId) }, o);
  events?.push({ kind: "apply", gm: true, occurrenceId: o.id });
  return { operations };
}

export function recordDelivery(run, ctx, cmd, events) {
  const o = run.occurrences[cmd.occurrenceId];
  if (!o) fail("unknown", "Unknown consequence.");
  const d = o.deliveries[cmd.deliveryId];
  if (!d) fail("unknown", "Unknown delivery.");
  if (d.status === "applied" && cmd.status === "applied") return { duplicate: true };
  d.status = cmd.status; // applied | failed | uncertain
  d.detail = cmd.detail ?? null;
  d.recordedAt = ctx.now();
  if (cmd.status === "applied" && d.kind === "damage") d.actualLoss = Number(cmd.detail?.amount ?? d.value);
  refreshStatus(run, ctx, o);
  return { status: o.status };
}

function refreshStatus(run, ctx, o) {
  const ds = Object.values(o.deliveries);
  const done = ds.filter(d => ["applied", "waived"].includes(d.status));
  const inFlight = ds.filter(d => ["applying", "uncertain"].includes(d.status));
  const planned = ds.filter(d => d.status === "planned" || d.status === "failed");
  if (!ds.length || done.length === ds.length) {
    o.status = "applied";
    if (o.requireActualLoss) {
      const loss = sum(ds.filter(d => d.kind === "damage").map(d => d.actualLoss ?? 0));
      const otherLoss = ds.some(d => d.kind !== "damage" && d.status === "applied");
      if (loss <= 0 && !otherLoss) {
        o.status = "unmet";
        logOcc(run, ctx, "unmet", { reason: "Mitigation reduced the required loss to zero." }, o);
        return;
      }
    }
    if (o.onPaid && !o.onPaidApplied) {
      o.onPaidApplied = true;
      run._pendingThen = [...(run._pendingThen ?? []), o.id];
    }
  } else if (inFlight.length) o.status = done.length ? "partially-applied" : "applying";
  else o.status = done.length ? "partially-applied" : "awaiting-confirmation";
  if (planned.length && !inFlight.length && done.length) o.status = "partially-applied";
  logOcc(run, ctx, "status", { status: o.status }, o);
}

export function reconcileDelivery(run, ctx, cmd) {
  const o = run.occurrences[cmd.occurrenceId];
  const d = o?.deliveries[cmd.deliveryId];
  if (!d) fail("unknown", "Unknown delivery.");
  if (!["applying", "uncertain", "failed"].includes(d.status)) fail("state", "Nothing to reconcile.");
  if (cmd.resolution === "applied") d.status = "applied";
  else if (cmd.resolution === "retry") d.status = "planned";
  else if (cmd.resolution === "skip") d.status = "waived";
  else fail("resolution", "Choose applied, retry or skip.");
  d.reconciled = { at: ctx.now(), resolution: cmd.resolution, note: cmd.note ?? "" };
  if (o.needsReconciliation && !Object.values(o.deliveries).some(x => ["applying", "uncertain"].includes(x.status))) o.needsReconciliation = null;
  refreshStatus(run, ctx, o);
  return { status: o.status };
}

/** Bind (or retarget) a future-encounter consequence to a concrete combat/scene. Never substitutes silently. */
export function bindOccurrence(run, ctx, cmd) {
  const o = run.occurrences[cmd.occurrenceId];
  if (!o) fail("unknown", "Unknown consequence.");
  if (!["pending", "awaiting-confirmation"].includes(o.status)) fail("state", `This consequence is ${o.status}.`);
  o.binding = { combatId: cmd.combatId ?? null, sceneId: cmd.sceneId ?? null, encounter: cmd.encounter ?? o.encounter, boundAt: ctx.now() };
  if (cmd.targets) o.targets = cmd.targets;
  buildPlan(run, ctx, o, {});
  logOcc(run, ctx, "bound", { binding: o.binding }, o);
  return planView(run, o);
}

export function setOccurrenceStatus(run, ctx, cmd, status, extra = {}) {
  const o = run.occurrences[cmd.occurrenceId];
  if (!o) fail("unknown", "Unknown consequence.");
  if (["applied", "waived", "superseded", "expired"].includes(o.status) && !extra.handled) return { status: o.status, duplicate: true };
  if (status === "applied" && extra.handled) {
    for (const d of Object.values(o.deliveries)) if (d.kind === "narrative") d.status = "applied";
  }
  o.status = status;
  o.history.push({ at: ctx.now(), status, reason: cmd.reason ?? "" });
  logOcc(run, ctx, status, { reason: cmd.reason ?? "" }, o);
  return { status };
}

/** Departed or missing targets are shown to the GM; later arrivals are never added. */
export function reconcileTargets(run, ctx, cmd) {
  const o = run.occurrences[cmd.occurrenceId];
  if (!o) fail("unknown", "Unknown consequence.");
  const t = o.targets.find(x => x.pid === cmd.pid);
  if (!t) fail("unknown", "Not a target.");
  if (cmd.action === "drop") {
    t.dropped = { at: ctx.now(), reason: cmd.reason ?? "" };
    for (const d of Object.values(o.deliveries)) if (d.pid === cmd.pid && d.status === "planned") d.status = "waived";
    if (o.saves[cmd.pid]?.status === "pending") o.saves[cmd.pid].status = "done";
  } else t.kept = { at: ctx.now() };
  refreshStatus(run, ctx, o);
  return { targets: o.targets };
}

/* ------------------------------------------------------------------ */
/*  Costs                                                              */
/* ------------------------------------------------------------------ */

export function offerOrChargeCost(run, ctx, eff, info, { applyThen }) {
  const key = `${info.source?.checkId ?? info.source?.fallbackId ?? info.source?.actionId ?? ""}|${eff.id ?? eff.consequence ?? eff.resource?.key ?? "cost"}`;
  const existing = Object.values(run.costs).find(c => c.key === key);
  if (existing) return existing;
  const lead = info.leadPid ?? info.check?.pid ?? null;
  const personal = (eff.who ?? "lead") === "lead";
  const cost = {
    id: ctx.idGen("cost"),
    key,
    label: eff.label ?? "Cost",
    actionId: info.action?.id ?? null,
    checkId: info.check?.id ?? null,
    tier: info.tier ?? null,
    leadPid: lead,
    mandatory: !!eff.mandatory,
    who: personal ? "lead" : "party",
    decider: personal ? lead : "gm",
    targets: personal ? [lead] : run.order.slice(),
    consequence: eff.consequence ?? null,
    resource: eff.resource ?? null,
    loseItem: eff.loseItem ?? null,
    then: eff.then ?? [],
    requireActualLoss: !!eff.requireActualLoss,
    visibility: eff.visibility ?? "public",
    status: "offered",
    createdAt: ctx.now()
  };
  run.costs[cost.id] = cost;
  logCost(run, ctx, cost.mandatory ? "charged" : "offered", cost);
  if (cost.mandatory) payCost(run, ctx, cost, { action: info.action, applyThen });
  return cost;
}

function logCost(run, ctx, type, cost) {
  run.seq += 1;
  run.log.push({ seq: run.seq, at: ctx.now(), type: `cost.${type}`, data: { costId: cost.id, label: cost.label }, gmOnly: cost.visibility === "gm", audience: cost.visibility === "private" ? { pids: cost.targets, gm: true } : null, round: run.round, phase: run.phase });
}

/** Feasibility preview for a cost (used by fallbacks and the GM board). */
export function costFeasibility(run, cost) {
  if (cost.resource && (run.resources[cost.resource.key] ?? 0) + Number(cost.resource.delta) < 0) return { ok: false, reason: `Not enough ${cost.resource.key}.` };
  if (cost.loseItem && !run.items.some(i => i.name === cost.loseItem && !i.lost)) return { ok: false, reason: `The party has no ${cost.loseItem}.` };
  return { ok: true };
}

export function payCost(run, ctx, cost, { applyThen }) {
  if (cost.status === "paid") return;
  const feas = costFeasibility(run, cost);
  if (!feas.ok) {
    cost.status = "unmet";
    cost.unmetReason = feas.reason;
    logCost(run, ctx, "unmet", cost);
    return;
  }
  if (cost.resource) run.resources[cost.resource.key] = (run.resources[cost.resource.key] ?? 0) + Number(cost.resource.delta);
  if (cost.loseItem) { const it = run.items.find(i => i.name === cost.loseItem && !i.lost); if (it) it.lost = true; }
  cost.status = "paid";
  if (cost.consequence) {
    const consDef = run.def.consequences.find(c => c.id === cost.consequence);
    if (consDef?.requireActualLoss) cost.requireActualLoss = true;
    const o = queue(run, ctx, cost.consequence, {
      source: { kind: "cost", costId: cost.id, actionId: cost.actionId, checkId: cost.checkId, round: run.round },
      info: { leadPid: cost.leadPid, check: run.checks[cost.checkId] ?? null },
      targets: cost.who === "lead" ? [cost.leadPid] : run.order.slice(),
      onPaid: cost.requireActualLoss ? { costId: cost.id } : null
    });
    cost.occurrenceId = o.id;
    if (cost.requireActualLoss) { o.requireActualLoss = true; return; }
  }
  if (cost.then?.length) applyThen(cost.then);
}

/* ------------------------------------------------------------------ */
/*  Triggers and groups                                                */
/* ------------------------------------------------------------------ */

export function fireTriggerOnce(run, ctx, ref, info, applyEffects) {
  const tr = run.def.triggers.find(t => t.id === ref);
  if (!tr) fail("unknown", `Unknown trigger ${ref}.`);
  const n = run.triggerCounts[ref] ?? 0;
  if (tr.limit != null && n >= tr.limit) return;
  run.triggerCounts[ref] = n + 1;
  applyEffects(run, ctx, tr.effects, { ...info, source: { kind: "trigger", triggerId: ref, round: run.round } });
}

export function groupMemberDone(run, check, ctx, events, finalizeGroupOutcome) {
  const g = run.groups[check.groupId];
  if (!g.completed.includes(check.pid)) g.completed.push(check.pid);
  const members = g.roster.filter(p => !g.excused.includes(p));
  const owed = members.filter(p => !g.completed.includes(p));
  run.seq += 1;
  run.log.push({ seq: run.seq, at: ctx.now(), type: "group.memberDone", data: { groupId: g.id, pid: check.pid, tier: check.result.tier }, gmOnly: false, audience: null, round: run.round, phase: run.phase });
  if (!owed.length) return finalizeGroupOutcome(run, g, ctx, events);
  return { tier: check.result.tier, owed };
}

/** Apply "then" effects whose cost required an actual loss, once the loss is confirmed. */
export function drainPendingThen(run, ctx, applyEffects, findAction) {
  const ids = run._pendingThen ?? [];
  run._pendingThen = [];
  for (const oid of ids) {
    const o = run.occurrences[oid];
    const cost = run.costs[o.onPaid?.costId];
    if (!cost) continue;
    const action = findAction(run.def, cost.actionId);
    applyEffects(run, ctx, cost.then, { action, check: run.checks[cost.checkId] ?? null, tier: cost.tier, leadPid: cost.leadPid, source: { kind: "cost", costId: cost.id, actionId: cost.actionId } });
  }
}
