/**
 * dnd5e adapter: proficiency, ability modifiers and labels from the live system data.
 * Proficiency uses the system's own calculation (expertise, half proficiency such as Jack of All Trades or
 * Remarkable Athlete, tool expertise). A flat numeric bonus never changes the multiplier.
 */
import { MODULE_ID, RollClass } from "./constants.js";
import { nativeAbility as fallbackNative, SKILLS, TOOLS, ABILITY_LABELS } from "../core/labels.js";

export function actorFor(run, pid) {
  const p = run?.participants?.[pid];
  if (!p?.actorUuid) return null;
  try { return fromUuidSync(p.actorUuid); } catch { return null; }
}

export function proficiency(actor, ap, ability) {
  if (!actor || !ap) return 0;
  if (ap.kind === "ability") return 0;
  const calc = globalThis.dnd5e?.dataModels?.actor?.CommonTemplate?.calculateSkillToolProficiency;
  const opts = ap.kind === "skill" ? { skill: ap.key } : { tool: ap.key };
  try {
    if (calc) return calc(actor, ability, opts)?.multiplier ?? 0;
  } catch (e) { console.warn(`${MODULE_ID} | proficiency lookup failed`, e); }
  // fallback: stored multiplier
  return ap.kind === "skill" ? (actor.system.skills?.[ap.key]?.value ?? 0) : (actor.system.tools?.[ap.key]?.value ?? 0);
}

export function abilityMod(actor, ability) {
  return actor?.system?.abilities?.[ability]?.mod ?? 0;
}

export function nativeAbility(ap) {
  if (ap.kind === "skill") return CONFIG.DND5E?.skills?.[ap.key]?.ability ?? fallbackNative(ap);
  if (ap.kind === "tool") return CONFIG.DND5E?.tools?.[ap.key]?.ability ?? fallbackNative(ap);
  return ap.key;
}

export function makeCtx(run, extra = {}) {
  return {
    idGen: (p = "") => `${p}${foundry.utils.randomID(12)}`,
    now: () => Date.now(),
    d4: () => Math.ceil(CONFIG.Dice.randomUniform() * 4),
    rollFormula: f => ({ total: new (RollClass())(f).evaluateSync({ maximize: false, strict: false }).total }),
    prof: (pid, ap, ability) => proficiency(actorFor(run, pid), ap, ability),
    abilityMod: (pid, ability) => abilityMod(actorFor(run, pid), ability),
    nativeAbility,
    ...extra
  };
}

export function labels() {
  const loc = k => (k ? game.i18n.localize(k) : k);
  const skills = {};
  for (const [k, v] of Object.entries(CONFIG.DND5E?.skills ?? {})) skills[k] = loc(v.label) || SKILLS[k] || k;
  const tools = {};
  const keyLabel = globalThis.dnd5e?.documents?.Trait?.keyLabel;
  for (const k of Object.keys(CONFIG.DND5E?.tools ?? TOOLS)) {
    let l = null;
    try { l = keyLabel?.(k, { trait: "tool" }); } catch { /* ignore */ }
    tools[k] = l || TOOLS[k] || k;
  }
  const abilities = {};
  for (const [k, v] of Object.entries(CONFIG.DND5E?.abilities ?? {})) abilities[k] = loc(v.label) || ABILITY_LABELS[k] || k;
  return { skills, tools, abilities };
}

/** Owners of an actor who are players (GMs control everyone anyway). */
export function ownersOf(actor) {
  if (!actor) return [];
  return game.users.filter(u => !u.isGM && actor.testUserPermission(u, "OWNER")).map(u => u.id);
}

/** Build a participant entry. Linked tokens share the actor; unlinked tokens stay distinct participants. */
export function participantFrom(doc) {
  // documentName only: the bare TokenDocument global is not guaranteed in Foundry v14
  const isToken = doc?.documentName === "Token";
  const actor = isToken ? doc.actor : doc;
  const linked = isToken ? doc.actorLink : true;
  const id = linked ? actor.id : `tok-${doc.id}`;
  return {
    id,
    name: isToken ? doc.name : actor.name,
    actorUuid: linked ? actor.uuid : actor.uuid, // synthetic actor uuid for unlinked tokens
    tokenUuids: isToken ? [doc.uuid] : [],
    owners: ownersOf(actor)
  };
}

/**
 * Everyone the GM can put into a challenge, in three groups:
 *  players – character actors assigned to or owned by a player
 *  gm      – character actors no player owns (GM-run PCs, test characters)
 *  npcs    – NPC actors in the world, plus unlinked tokens on the viewed scene (each is its own participant)
 */
export function candidateGroups() {
  const players = candidatePCs();
  const taken = new Set(players.map(a => a.id));
  const byName = (a, b) => a.name.localeCompare(b.name);
  const gm = game.actors.filter(a => a.type === "character" && !taken.has(a.id)).sort(byName);
  const npcs = game.actors.filter(a => a.type === "npc").sort(byName)
    .map(a => ({ uuid: a.uuid, name: a.name, img: a.img }));
  const tokens = (canvas?.scene?.tokens ?? []).filter(t => !t.actorLink && t.actor)
    .map(t => ({ uuid: t.uuid, name: t.name, img: t.texture?.src ?? t.actor.img, token: true }));
  const row = a => ({ uuid: a.uuid, name: a.name, img: a.img });
  return { players: players.map(row), gm: gm.map(row), npcs: [...npcs, ...tokens] };
}

/** Candidate PCs: assigned characters first, then any character actor a player owns. */
export function candidatePCs() {
  const out = new Map();
  for (const u of game.users.filter(u => !u.isGM && u.character)) out.set(u.character.id, u.character);
  for (const a of game.actors.filter(a => a.type === "character" && a.hasPlayerOwner)) out.set(a.id, a);
  return [...out.values()];
}
