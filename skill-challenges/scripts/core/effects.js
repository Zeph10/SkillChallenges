/**
 * Outcome effects. One tier outcome can carry several effects. Each one is logged with its source so corrections
 * and undo can show what depended on it.
 */
import { findAction } from "./schema.js";
import { clamp, fail } from "./util.js";
import { addKnowledge } from "./knowledge.js";
import * as occ from "./occurrences.js";
import { changeState } from "./states.js";
import { evaluate } from "./criteria.js";

function logEffect(run, ctx, type, data, source, visibility = "public", audience = null) {
  run.seq += 1;
  run.log.push({ seq: run.seq, at: ctx.now(), type: `effect.${type}`, data: { ...data, source }, gmOnly: visibility === "gm", audience, round: run.round, phase: run.phase });
}

function recipients(run, spec, info) {
  const lead = info.leadPid;
  switch (spec ?? "self") {
    case "self": case "lead": return lead ? [lead] : [];
    case "party": return run.order.slice();
    case "helpers": return info.check ? info.check.aid.filter(a => a.status === "committed").map(a => a.pid) : [];
    case "beneficiary": case "chosen": return info.check?.beneficiary ? [info.check.beneficiary] : (lead ? [lead] : []);
    case "group": return info.group ? info.group.roster.filter(p => !info.group.excused.includes(p)) : [];
    default: return Array.isArray(spec) ? spec : [spec];
  }
}

function expandKey(key, info) {
  return String(key).replaceAll("{action}", info.action?.id ?? "");
}

export function markResolved(run, ctx, actionId, how, source) {
  const st = run.actions[actionId];
  const action = findAction(run.def, actionId);
  if (!st || st.resolved) return false;
  st.resolved = true;
  st.resolvedBy = how;
  if (action.category === "threat") run.stats.threatsNeutralized += 1;
  if (action.category === "obstacle") run.stats.obstaclesPassed += 1;
  if (action.category === "boon") run.stats.boonsFound += 1;
  logEffect(run, ctx, "resolve", { actionId, how: how?.kind ?? "outcome" }, source, action.hidden ? "gm" : "public");
  return true;
}

export function changeTrack(run, ctx, trackId, delta, { set = null, carryTo = undefined } = {}, source) {
  const tdef = run.def.tracks.find(t => t.id === trackId);
  if (!tdef) fail("unknown", `Unknown track ${trackId}.`);
  const before = run.tracks[trackId] ?? 0;
  const raw = set !== null ? Number(set) : before + Number(delta);
  const after = clamp(raw, tdef.min, tdef.max);
  run.tracks[trackId] = after;
  const excess = raw - after;
  const dest = carryTo === undefined ? tdef.carryTo : carryTo;
  logEffect(run, ctx, "track", { trackId, before, after, excess }, source, tdef.visibility === "gm" ? "gm" : "public");
  if (excess !== 0 && dest) changeTrack(run, ctx, dest, excess, {}, { ...source, carriedFrom: trackId });
  return { before, after, excess };
}

/**
 * @param {object} info { action, check, tier, leadPid, group, events, source }
 */
export function applyEffects(run, ctx, effects, info) {
  for (const eff of effects ?? []) applyEffect(run, ctx, eff, info);
}

export function applyEffect(run, ctx, eff, info) {
  const source = info.source ?? {};
  // optional guard on the acting PC ("... if PC Bearer >= 1")
  if (eff.when && !evaluate(eff.when, run, { pid: info.leadPid })) return;
  const vis = eff.visibility ?? "public";
  const targetId = eff.target ?? info.action?.id;
  switch (eff.type) {
    case "resolve":
      markResolved(run, ctx, targetId, { kind: source.kind ?? "outcome", checkId: info.check?.id ?? null, tier: info.tier }, source);
      break;
    case "stage": {
      const st = run.actions[targetId];
      const action = findAction(run.def, targetId);
      if (st.stageAdvancedRound === run.round) {
        logEffect(run, ctx, "stageCapped", { actionId: targetId }, source, "gm");
        break; // at most one stage per numbered round
      }
      st.stage = Math.min(action.stages, st.stage + 1);
      st.stageAdvancedRound = run.round;
      if (st.stage >= action.stages) markResolved(run, ctx, targetId, { kind: "stages" }, source);
      else st.stageOpensRound = run.round + 1; // next stage accepts attempts next round
      logEffect(run, ctx, "stage", { actionId: targetId, stage: st.stage, of: action.stages }, source, action.hidden ? "gm" : "public");
      break;
    }
    case "availableLater": {
      const st = run.actions[targetId];
      st.persistentOverride = true;
      break;
    }
    case "unlock": run.actions[eff.target].unlocked = true; logEffect(run, ctx, "unlock", { actionId: eff.target }, source, vis); break;
    case "lock": run.actions[eff.target].unlocked = false; logEffect(run, ctx, "lock", { actionId: eff.target }, source, vis); break;
    case "expire": run.actions[eff.target].expired = true; logEffect(run, ctx, "expire", { actionId: eff.target }, source, vis); break;
    case "track": changeTrack(run, ctx, eff.track, eff.delta ?? 0, { set: eff.set ?? null, carryTo: eff.carryTo }, source); break;
    case "flag":
      run.flags[eff.key] = eff.value ?? true;
      logEffect(run, ctx, "flag", { key: eff.key, value: run.flags[eff.key] }, source, vis);
      break;
    case "resource": {
      const before = run.resources[eff.key] ?? 0;
      run.resources[eff.key] = Math.max(0, before + Number(eff.delta ?? 0));
      logEffect(run, ctx, "resource", { key: eff.key, before, after: run.resources[eff.key] }, source, vis);
      break;
    }
    case "item": {
      for (const owner of eff.to === "party" || !eff.to ? ["party"] : recipients(run, eff.to, info)) {
        run.items.push({ id: ctx.idGen("itm"), name: eff.name, owner, source: { ...source }, lost: false, visibility: vis });
      }
      logEffect(run, ctx, "item", { name: eff.name, to: eff.to ?? "party" }, source, vis);
      break;
    }
    case "loseItem": {
      const it = run.items.find(i => i.name === eff.name && !i.lost);
      if (it) { it.lost = true; logEffect(run, ctx, "loseItem", { name: eff.name }, source, vis); }
      break;
    }
    case "benefit": case "bane": case "advantage": {
      let owners;
      if (eff.type === "bane") owners = eff.to === "personal" ? recipients(run, eff.target ?? "lead", info) : ["gm"];
      else owners = eff.to === "party" ? ["party"] : recipients(run, eff.to ?? "self", info);
      for (const owner of owners) {
        const award = {
          id: ctx.idGen("awd"), kind: eff.type, owner, count: Number(eff.count ?? 1), spent: 0,
          source: info.action ? `${info.action.name}` : (source.kind ?? "effect"),
          sourceVisibility: vis === "gm" ? "gm" : "public",
          carryForward: !!eff.carryForward,
          name: eff.name ?? null,
          eligible: eff.eligible ?? (eff.type === "advantage" ? { check: true, save: false } : { ...run.def.defaults.dice.eligible }),
          scope: eff.scope ?? null,
          expiry: eff.expiry ?? (eff.carryForward ? "longRest" : run.def.defaults.dice.expiry),
          status: "active",
          round: run.round
        };
        run.awards.push(award);
        logEffect(run, ctx, eff.type, { awardId: award.id, owner, count: award.count }, source, owner === "gm" ? "gm" : vis,
          owner !== "party" && owner !== "gm" ? { pids: [owner], gm: true } : null);
      }
      break;
    }
    case "reveal": {
      const key = expandKey(eff.key, info);
      const to = eff.to ?? "self";
      if (to === "party") {
        run.partyKnowledge[key] = { at: ctx.now(), source: info.action?.name ?? "reveal", includeLate: !!eff.includeLate };
        for (const pid of run.order) addKnowledge(run, ctx, pid, key, { source: info.action?.name ?? "reveal", silent: true });
        logEffect(run, ctx, "reveal", { key, to: "party" }, source, "public");
      } else {
        const pids = recipients(run, to, info);
        for (const pid of pids) addKnowledge(run, ctx, pid, key, { source: info.action?.name ?? "reveal" });
        logEffect(run, ctx, "reveal", { key, to: pids }, source, "gm", { pids, gm: true });
      }
      break;
    }
    case "consequence":
      occ.queue(run, ctx, eff.ref, { source, info, targets: eff.targets, timing: eff.timing, key: eff.key });
      break;
    case "cost":
      occ.offerOrChargeCost(run, ctx, eff, info, { applyThen: (effects) => applyEffects(run, ctx, effects, info) });
      break;
    case "text":
      logEffect(run, ctx, "text", { text: eff.text }, source, vis);
      break;
    case "state":
      for (const pid of recipients(run, eff.to ?? "self", info)) changeState(run, ctx, pid, eff.state, { delta: eff.delta ?? 0, set: eff.set ?? null }, source, logEffect);
      break;
    case "trigger":
      // chains are evaluated by the round-close cycle detector; outside a close we fire once
      info.fireTrigger ? info.fireTrigger(eff.ref) : occ.fireTriggerOnce(run, ctx, eff.ref, info, applyEffects);
      break;
    case "reminder":
      run.reminders.push({ id: ctx.idGen("rem"), challenge: eff.challenge, adjustment: eff.adjustment, status: "open", source: { ...source } });
      logEffect(run, ctx, "reminder", { challenge: eff.challenge }, source, "gm");
      break;
    default:
      fail("effect", `Unknown effect type ${eff.type}.`);
  }
}
