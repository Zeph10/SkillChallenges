/**
 * Native dnd5e rolls. The module never builds its own d20 formula: it calls Actor#rollSkill, #rollToolCheck,
 * #rollAbilityCheck and #rollSavingThrow, so sheet proficiency, expertise, bonuses, advantage sources and roll
 * dialog features all apply. Challenge dice are added by the authority afterwards, exactly once.
 */
import { MODULE_ID, FLAG } from "./constants.js";
import { actorFor } from "./adapter.js";

/** Map our visibility to a v14 message mode id (keys of CONFIG.ChatMessage.modes). */
export function messageMode(visibility) {
  const keys = Object.keys(CONFIG.ChatMessage?.modes ?? {});
  const pick = (re, fallback) => keys.find(k => re.test(k)) ?? fallback;
  if (visibility === "blind") return pick(/blind/i, "blind");
  if (visibility === "private") return pick(/^gm|gmroll/i, "gm");
  return pick(/^public|publicroll/i, "public");
}

/**
 * Perform the native roll for a frozen check on this client. Returns the facts the authority verifies, or null if
 * the dialog was cancelled before any result existed.
 */
export async function performNativeRoll(runId, rr) {
  const actor = await fromUuid(rr.actorUuid);
  if (!actor) throw new Error("This character's actor could not be found.");
  const message = { rollMode: messageMode(rr.visibility), data: { flags: { [FLAG]: { runId, checkId: rr.checkId } } } };
  // the ability is part of the frozen declaration: changing it in the dialog would invalidate Aid
  const dialog = { options: { chooseAbility: false } };
  // Only set keys we mean: dnd5e merges this config over the advantage it computed from the sheet, so an explicit
  // undefined would erase a sheet's own advantage source.
  const base = { ability: rr.ability };
  if (rr.advantage) base.advantage = true;
  let rolls;
  if (rr.kind === "skill") rolls = await actor.rollSkill({ ...base, skill: rr.key }, dialog, message);
  else if (rr.kind === "tool" && (actor.type === "character" || actor.system?.tools?.[rr.key])) rolls = await actor.rollToolCheck({ ...base, tool: rr.key }, dialog, message);
  // NPCs usually have no tool entries: roll the frozen ability instead (proficiency was already counted as none)
  else if (rr.kind === "tool") rolls = await actor.rollAbilityCheck({ ...base }, {}, message);
  else if (rr.kind === "save") rolls = await actor.rollSavingThrow({ ...base, ...(rr.dc != null ? { target: rr.dc } : {}) }, {}, message);
  else rolls = await actor.rollAbilityCheck({ ...base }, {}, message);
  const roll = Array.isArray(rolls) ? rolls[0] : rolls;
  if (!roll) return null;
  const msg = roll.parent ?? null;
  return {
    nativeTotal: roll.total,
    d20: roll.d20?.total ?? roll.dice?.[0]?.total ?? null,
    messageId: msg?.id ?? null,
    resultKey: msg ? `${msg.id}:0` : null
  };
}

/** Recent chat rolls by this actor that could be attached to a check (for "use an existing roll"). */
export function candidateChatRolls(run, pid, { since = 0 } = {}) {
  const actor = actorFor(run, pid);
  const p = run.participants[pid];
  const out = [];
  for (const m of game.messages.contents.slice(-80).reverse()) {
    if (!m.rolls?.length) continue;
    const sp = m.speaker ?? {};
    const matches = (actor && sp.actor === actor.id) || (p?.tokenUuids ?? []).some(u => u.endsWith(`Token.${sp.token}`));
    if (!matches) continue;
    m.rolls.forEach((r, i) => {
      if (!r.dice?.some(d => d.faces === 20)) return;
      out.push({ messageId: m.id, index: i, total: r.total, flavor: m.flavor ?? "", at: m.timestamp, key: `${m.id}:${i}`, d20: r.dice.find(d => d.faces === 20)?.total ?? null, before: m.timestamp < since });
    });
  }
  return out;
}

/**
 * Authority-side verification of a claimed Foundry roll: the message exists, belongs to the right actor and author,
 * carries the right total, and (for module rolls) is bound to this check. Returns facts to merge into the command.
 */
export async function verifyResult(run, cmd, user) {
  if (!cmd.messageId) {
    if (user.isGM) return { ok: true, patch: {} };
    return { ok: false, message: "A roll result must come from a chat message." };
  }
  let msg = game.messages.get(cmd.messageId);
  for (let i = 0; !msg && i < 10; i++) { await new Promise(r => setTimeout(r, 200)); msg = game.messages.get(cmd.messageId); }
  if (!msg) return { ok: false, message: "That roll's chat message was not found." };
  const check = run.checks[cmd.checkId];
  if (!check) return { ok: false, message: "Unknown check." };
  const index = Number(String(cmd.resultKey ?? `${cmd.messageId}:0`).split(":")[1] ?? 0);
  const roll = msg.rolls?.[index];
  if (!roll) return { ok: false, message: "That message has no roll." };
  const p = run.participants[check.pid];
  const actorId = p?.actorUuid ? fromUuidSync(p.actorUuid)?.id : null;
  if (msg.speaker?.actor && actorId && msg.speaker.actor !== actorId && !(p.aliases ?? []).some(a => a.endsWith(msg.speaker.actor))) {
    return { ok: false, message: "That roll belongs to a different character." };
  }
  if (!user.isGM && msg.author?.id !== user.id) return { ok: false, message: "You can only attach your own rolls." };
  if (cmd.source === "native") {
    const bound = msg.getFlag(FLAG, "checkId");
    if (bound !== check.id) return { ok: false, message: "That roll was made for a different check." };
    const usedAbility = roll.data?.abilityId ?? msg.system?.ability ?? null;
    if (check.frozen?.ability && usedAbility && usedAbility !== check.frozen.ability) return { ok: false, message: "The ability was changed in the roll dialog. Cancel and redeclare instead." };
  }
  const d20 = roll.d20?.total ?? roll.dice?.find(d => d.faces === 20)?.total ?? null;
  return { ok: true, patch: { nativeTotal: roll.total, d20, rolledAt: msg.timestamp, resultKey: `${msg.id}:${index}` } };
}
