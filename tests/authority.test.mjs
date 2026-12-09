/**
 * Authority pipeline with stubs: dice pre-rolling (async Roll) feeding the synchronous engine, persistence call,
 * idempotent replays and player result sanitizing. Not a Foundry test.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import "./foundry-stubs.js";

const faces = [];
const { PCS } = await import("./harness.js");
const fakeActor = pc => ({ id: pc, system: { skills: Object.fromEntries(Object.entries(PCS[pc].skills).map(([k, v]) => [k, { value: v }])), tools: Object.fromEntries(Object.entries(PCS[pc].tools).map(([k, v]) => [k, { value: v }])), abilities: Object.fromEntries(Object.entries(PCS[pc].abilities).map(([k, v]) => [k, { mod: v }])) } });
globalThis.fromUuidSync = uuid => (uuid?.startsWith("Actor.") ? fakeActor(uuid.slice(6)) : null);
globalThis.Roll = class { constructor(f) { this.formula = f; } async evaluate() { this.total = faces.shift(); return this; } };
globalThis.game.settings.get = (m, k) => (k === "combatDefault" ? "pause" : false);
const { authority } = await import("../skill-challenges/scripts/foundry/authority.js");
const { store } = await import("../skill-challenges/scripts/foundry/storage.js");
const { driver } = await import("./harness.js");
let saves = 0;
store.saveRun = async () => { saves++; };

test("authority pre-rolls exactly the dice the engine asks for and sanitizes player results", async () => {
  const d = driver();
  authority.runs.set(d.run.id, d.run);
  authority.loaded = true;
  const gm = { id: "gm1", isGM: true };
  const cat = { id: "cat", isGM: false }, ben = { id: "ben", isGM: false };
  await authority.command(d.run.id, { type: "start", requestId: "a1" }, gm);
  for (const p of ["elin", "corin", "bram", "dara"]) await authority.command(d.run.id, { type: "pass", pid: p, requestId: `p-${p}` }, gm);
  await authority.command(d.run.id, { type: "beginRounds", requestId: "a2" }, gm);
  const dec = await authority.command(d.run.id, { type: "declare", pid: "bram", actionId: "grille", approachId: "athletics", requestId: "a3" }, cat);
  assert.equal(dec.ok, true);
  assert.ok(dec.result.checkId);
  await authority.command(d.run.id, { type: "offerAid", pid: "corin", checkId: dec.result.checkId, approachId: "athletics", requestId: "a4" }, ben);
  await authority.command(d.run.id, { type: "roll", checkId: dec.result.checkId, requestId: "a5" }, cat);
  faces.push(3);
  // manual totals are GM-only; the player path needs a chat message, so the GM enters this one
  const res = await authority.command(d.run.id, { type: "submitResult", checkId: dec.result.checkId, nativeTotal: 11, source: "manual", requestId: "a6" }, gm);
  assert.equal(res.ok, true);
  assert.equal(d.run.checks[dec.result.checkId].result.total, 14);
  assert.equal(faces.length, 0, "exactly one d4 was pre-rolled");
  // a player asking with a forged manual total is refused
  const forged = await authority.command(d.run.id, { type: "submitResult", checkId: dec.result.checkId, nativeTotal: 20, source: "manual", requestId: "x" }, cat);
  assert.equal(forged.ok, false);
  // replay returns without re-executing or re-saving
  const before = saves;
  const replay = await authority.command(d.run.id, { type: "submitResult", checkId: dec.result.checkId, nativeTotal: 11, source: "manual", requestId: "a6" }, gm);
  assert.equal(replay.replay, true);
  assert.equal(saves, before);
  // a player's view request only returns their own PCs
  const v = authority.viewFor(d.run, cat);
  assert.deepEqual(Object.keys(v.pcs), ["bram"]);
  assert.equal(v.gm, undefined);
});
