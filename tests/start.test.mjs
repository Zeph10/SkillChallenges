/**
 * Starting a run from the GM start dialog: GM-run PCs, NPC actors and unlinked tokens as participants,
 * nobody preselected, and failures reported instead of swallowed. Not a Foundry test.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import "./foundry-stubs.js";

const actor = (id, name, type, owners = []) => ({ id, name, type, uuid: `Actor.${id}`, documentName: "Actor", img: "", hasPlayerOwner: owners.length > 0,
  testUserPermission: u => owners.includes(u.id), system: { skills: {}, tools: {}, abilities: {} } });
const ACTORS = [actor("pc1", "Aria", "character", ["p1"]), actor("gmpc", "Test Fighter", "character"), actor("orc", "Orc", "npc")];
const token = { id: "t1", uuid: "Scene.s.Token.t1", documentName: "Token", name: "Goblin 2", actorLink: false, actor: { ...actor("gob", "Goblin", "npc"), uuid: "Scene.s.Token.t1.Actor.gob" }, texture: { src: "" } };
game.actors = { filter: f => ACTORS.filter(f), getName: n => ACTORS.find(a => a.name === n) };
game.users = { activeGM: { id: "gm1" }, filter: f => [{ id: "gm1", isGM: true }, { id: "p1", isGM: false, character: null }].filter(f), find: () => null, get: () => null };
globalThis.canvas = { scene: { tokens: [token] }, tokens: { controlled: [] } };
globalThis.fromUuid = async u => (u === token.uuid ? token : ACTORS.find(a => a.uuid === u) ?? null);
globalThis.fromUuidSync = u => (u === token.uuid ? token : ACTORS.find(a => a.uuid === u) ?? null);
globalThis.game.settings.get = (m, k) => (k === "combatDefault" ? "pause" : false);

const { candidateGroups } = await import("../skill-challenges/scripts/foundry/adapter.js");
const { authority } = await import("../skill-challenges/scripts/foundry/authority.js");
const { store } = await import("../skill-challenges/scripts/foundry/storage.js");
const { WATCHTOWER } = await import("../skill-challenges/scripts/core/examples/watchtower.js");
store.saveRun = async () => {};

test("candidates split into player PCs, GM's characters and NPCs", () => {
  const g = candidateGroups();
  assert.deepEqual(g.players.map(x => x.name), ["Aria"]);
  assert.deepEqual(g.gm.map(x => x.name), ["Test Fighter"]);
  assert.deepEqual(g.npcs.map(x => x.name), ["Orc", "Goblin 2"]);
  assert.equal(g.npcs[1].token, true);
});

test("a GM-run PC, an NPC and an unlinked token start a run the GM can act in", async () => {
  authority.library = { templates: [structuredClone(WATCHTOWER)] };
  authority.loaded = true;
  const gm = { id: "gm1", isGM: true };
  const res = await authority.startRun({ templateId: WATCHTOWER.id, participants: ["Actor.gmpc", "Actor.orc", token.uuid, "Actor.gmpc", "Actor.gone"], name: "Test", start: true }, gm);
  assert.equal(res.ok, true, JSON.stringify(res.error));
  assert.deepEqual(res.missing, ["Actor.gone"]);
  const run = authority.runs.get(res.runId);
  assert.equal(run.status, "active");
  assert.deepEqual(run.order, ["gmpc", "orc", "tok-t1"]);
  assert.deepEqual(run.participants.gmpc.owners, []);
  // the GM acts for an unowned participant
  const r = await authority.command(run.id, { type: "pass", pid: "orc", requestId: "x1" }, gm);
  assert.equal(r.ok, true, JSON.stringify(r.error));
});

test("starting with nobody, or a bad template, reports why", async () => {
  const gm = { id: "gm1", isGM: true };
  const none = await authority.startRun({ templateId: WATCHTOWER.id, participants: [], start: true }, gm);
  assert.equal(none.ok, false);
  assert.match(none.error.message, /NoParticipants/);
  const bad = await authority.startRun({ templateId: "nope", participants: ["Actor.gmpc"] }, gm);
  assert.equal(bad.ok, false);
});
