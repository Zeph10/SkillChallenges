/**
 * Applies GM-confirmed deliveries to the world, at most once each. Every world change carries a marker written in
 * the same operation (actor flag inside the damage update, effect flag, token flag), so after an interruption the
 * authority can tell what already happened instead of guessing.
 */
import { MODULE_ID, FLAG } from "./constants.js";

const markerKey = (occurrenceId, deliveryId) => `${occurrenceId}_${deliveryId}`.replace(/[^a-zA-Z0-9_-]/g, "_");

export function registerExecutorHooks() {
  // Write the delivery marker inside the same actor update that changes HP.
  Hooks.on("dnd5e.preApplyDamage", (actor, amount, updates, options) => {
    const k = options?.skillChallenges?.marker;
    if (k) updates[`flags.${FLAG}.deliveries.${k}`] = { at: Date.now(), amount };
    return true;
  });
}

async function resolveActor(uuid, name) {
  if (uuid) { const a = await fromUuid(uuid); if (a) return a.actor ?? a; }
  if (name) return game.actors.getName(name) ?? null;
  return null;
}

async function applyDamage(op) {
  const actor = await resolveActor(op.actorUuid);
  if (!actor) return { status: "failed", detail: { reason: "Actor not found in this world." } };
  const k = markerKey(op.occurrenceId, op.deliveryId);
  const existing = actor.getFlag(FLAG, `deliveries.${k}`);
  if (existing) return { status: "applied", detail: { amount: existing.amount, alreadyApplied: true } };
  const damages = [{ value: op.value, type: op.type ?? undefined }];
  const calc = actor.calculateDamage?.(damages, {}) || null;
  const amount = calc ? calc.amount : op.value;
  if (typeof actor.applyDamage !== "function") return { status: "failed", detail: { reason: "This actor cannot take damage automatically; apply it by hand." , manual: true } };
  await actor.applyDamage(damages, { skillChallenges: { marker: k } });
  return { status: "applied", detail: { amount, mitigated: op.value - amount } };
}

async function applyCondition(op) {
  const actor = await resolveActor(op.actorUuid);
  if (!actor) return { status: "failed", detail: { reason: "Actor not found in this world." } };
  const k = markerKey(op.occurrenceId, op.deliveryId);
  if (actor.effects.some(e => e.getFlag(FLAG, "delivery") === k)) return { status: "applied", detail: { alreadyApplied: true } };
  if (op.condition === "exhaustion" && actor.system?.attributes?.exhaustion !== undefined) {
    if (actor.getFlag(FLAG, `deliveries.${k}`)) return { status: "applied", detail: { alreadyApplied: true } };
    await actor.update({ "system.attributes.exhaustion": (actor.system.attributes.exhaustion ?? 0) + 1, [`flags.${FLAG}.deliveries.${k}`]: { at: Date.now() } });
    return { status: "applied", detail: { stacked: true } };
  }
  const current = actor.effects.find(e => e.statuses?.has?.(op.condition));
  if (current) {
    const rounds = current.duration?.rounds ?? null;
    if (op.stacking === "stack") return { status: "failed", detail: { reason: `${op.condition} does not stack in this system; GM ruling needed.`, manual: true } };
    if (op.stacking === "stronger" && (rounds === null || op.rounds === null)) return { status: "failed", detail: { reason: `Cannot compare durations for ${op.condition}; GM ruling needed. Existing: ${current.name}.`, manual: true } };
    const next = op.stacking === "extend" ? (rounds ?? 0) + (op.rounds ?? 0) : op.stacking === "stronger" ? Math.max(rounds ?? 0, op.rounds ?? 0) : op.rounds;
    await current.update({ "duration.rounds": next ?? null, [`flags.${FLAG}.delivery`]: k });
    return { status: "applied", detail: { refreshed: true, rounds: next } };
  }
  const eff = await actor.toggleStatusEffect(op.condition, { active: true });
  const created = eff?.documentName === "ActiveEffect" ? eff : actor.effects.find(e => e.statuses?.has?.(op.condition));
  if (created) await created.update({ ...(op.rounds ? { "duration.rounds": op.rounds } : {}), [`flags.${FLAG}.delivery`]: k });
  return { status: created ? "applied" : "uncertain", detail: {} };
}

async function applyBuff(op, actorOverride = null) {
  const actor = actorOverride ?? (await resolveActor(op.actorUuid));
  if (!actor) return { status: "failed", detail: { reason: "Actor not found in this world." } };
  const k = markerKey(op.occurrenceId, op.deliveryId) + (actorOverride ? `_${actor.id}` : "");
  if (actor.effects.some(e => e.getFlag(FLAG, "delivery") === k)) return { status: "applied", detail: { alreadyApplied: true } };
  await actor.createEmbeddedDocuments("ActiveEffect", [{
    type: "base",
    name: op.buff.name ?? op.sourceName,
    img: op.buff.img ?? "icons/svg/aura.svg",
    system: { changes: op.buff.changes ?? [] },
    duration: op.buff.rounds ? { rounds: op.buff.rounds } : {},
    flags: { [FLAG]: { delivery: k } }
  }]);
  return { status: "applied", detail: {} };
}

function tokensForSlot(occurrenceId, slot) {
  const out = [];
  for (const s of game.scenes) for (const tk of s.tokens) {
    const f = tk.getFlag(FLAG, "spawn");
    if (f?.occurrenceId === occurrenceId && f?.slot === slot) out.push(tk);
  }
  return out;
}

async function applySpawn(op, run) {
  const existing = tokensForSlot(op.occurrenceId, op.slot);
  if (existing.length) return { status: "applied", detail: { tokenUuid: existing[0].uuid, alreadyPlaced: true } };
  const o = run.occurrences[op.occurrenceId];
  const scene = game.scenes.get(o?.binding?.sceneId) ?? game.scenes.viewed;
  if (!scene) return { status: "failed", detail: { reason: "No scene to place the creature on." } };
  const actor = await resolveActor(op.actorUuid, op.actorName);
  if (!actor) return { status: "failed", detail: { reason: `No actor named "${op.actorName ?? "?"}" in this world. Link an actor in Pending consequences.` } };
  const grid = scene.grid?.size ?? 100;
  const x = Math.round((scene.width ?? grid * 10) / 2 + (op.slot - 1) * grid);
  const y = Math.round((scene.height ?? grid * 10) / 2);
  const td = await actor.getTokenDocument({ x, y, hidden: true, flags: { [FLAG]: { spawn: { occurrenceId: op.occurrenceId, slot: op.slot, runId: run.id } } } }, { parent: scene });
  const [tok] = await scene.createEmbeddedDocuments("Token", [td.toObject()]);
  if (o?.binding?.combatId) {
    const combat = game.combats.get(o.binding.combatId);
    if (combat && !combat.combatants.some(c => c.tokenId === tok.id)) {
      await combat.createEmbeddedDocuments("Combatant", [{ tokenId: tok.id, sceneId: scene.id, actorId: tok.actorId, hidden: true }]);
    }
  }
  return { status: "applied", detail: { tokenUuid: tok.uuid, placedHidden: true } };
}

async function applyEnemyBuff(op, run) {
  const o = run.occurrences[op.occurrenceId];
  const combat = game.combats.get(o?.binding?.combatId);
  if (!combat) return { status: "failed", detail: { reason: "Bind this effect to a combat first." } };
  const filter = (op.filter ?? "").toLowerCase();
  const actors = combat.combatants.map(c => c.actor).filter(a => a && !a.hasPlayerOwner && (!filter || a.name.toLowerCase().includes(filter)));
  for (const a of actors) await applyBuff(op, a);
  return { status: actors.length ? "applied" : "failed", detail: { count: actors.length, reason: actors.length ? undefined : "No matching enemies in that combat." } };
}

/** Execute confirmed operations. Returns one report per delivery for recordDelivery. */
export async function executeOperations(run, operations) {
  const reports = [];
  for (const op of operations) {
    let rep;
    try {
      switch (op.kind) {
        case "damage": rep = await applyDamage(op); break;
        case "condition": rep = await applyCondition(op); break;
        case "buff": rep = await applyBuff(op); break;
        case "spawn": rep = await applySpawn(op, run); break;
        case "enemyBuff": rep = await applyEnemyBuff(op, run); break;
        case "narrative": case "none": rep = { status: "applied", detail: { narrative: true } }; break;
        default: rep = { status: "failed", detail: { reason: `Unknown delivery ${op.kind}` } };
      }
    } catch (e) {
      console.error(`${MODULE_ID} | delivery failed`, e);
      rep = { status: "uncertain", detail: { reason: e.message } };
    }
    reports.push({ occurrenceId: op.occurrenceId, deliveryId: op.deliveryId, opId: op.opId, ...rep });
  }
  return reports;
}

/**
 * After a reload or GM handover: deliveries left "applying" are checked against their world markers. A marker
 * means applied. No marker means "uncertain" and goes to the GM: a missing token is not proof it was never placed.
 */
export async function reconcileOccurrences(run) {
  let changed = false;
  for (const o of Object.values(run.occurrences)) {
    for (const d of Object.values(o.deliveries ?? {})) {
      if (d.status !== "applying") continue;
      let found = false;
      const k = markerKey(o.id, d.id);
      if (d.kind === "damage" || d.kind === "condition" || d.kind === "buff") {
        const actor = d.actorUuid ? await fromUuid(d.actorUuid) : null;
        const a = actor?.actor ?? actor;
        found = !!(a?.getFlag(FLAG, `deliveries.${k}`) || a?.effects?.some(e => e.getFlag(FLAG, "delivery") === k));
      } else if (d.kind === "spawn") found = tokensForSlot(o.id, d.slot).length > 0;
      d.status = found ? "applied" : "uncertain";
      d.detail = { ...(d.detail ?? {}), reconciled: found ? "marker found" : "no marker found; check before retrying" };
      changed = true;
    }
    if (changed) {
      const ds = Object.values(o.deliveries);
      if (ds.every(x => ["applied", "waived"].includes(x.status))) o.status = "applied";
      else if (ds.some(x => x.status === "uncertain")) o.status = "partially-applied";
    }
  }
  return changed;
}
