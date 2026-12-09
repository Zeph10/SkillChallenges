/** Recap wording: waived consequences and untouched boons. */
import { test } from "node:test";
import assert from "node:assert/strict";
const { driver } = await import("./harness.js");
const { playerRecap, gmRecap, recapText } = await import("../skill-challenges/scripts/core/recap.js");

test("waived consequences are left out for players and marked for the GM; attempted or required boons are not 'untouched'", () => {
  const d = driver();
  d.gm({ type: "start" });
  for (const p of d.run.order) d.as(p, { type: "pass" });
  d.gm({ type: "beginRounds" });
  // bram fails the grille: the partial cost path is not needed, a failure on the beacon is enough to attempt a boon
  const g = d.as("bram", { type: "declare", actionId: "grille", approachId: "athletics" });
  d.as("bram", { type: "roll", checkId: g.result.checkId });
  d.as("bram", { type: "submitResult", checkId: g.result.checkId, nativeTotal: 13, source: "fixed" });
  const gear = d.as("dara", { type: "declare", actionId: "gear", approachId: d.run.def.actions.find(a => a.id === "gear").approaches[0].id });
  d.as("dara", { type: "roll", checkId: gear.result.checkId });
  d.as("dara", { type: "submitResult", checkId: gear.result.checkId, nativeTotal: 2, source: "fixed" });
  const occ = Object.values(d.run.occurrences)[0];
  assert.ok(occ, "the grille's partial result queued a consequence");
  d.gm({ type: "waiveOccurrence", occurrenceId: occ.id, reason: "test" });
  const player = recapText(playerRecap(d.run, { party: true }));
  const gm = recapText(gmRecap(d.run), { gm: true });
  assert.ok(!player.includes(occ.name), "player recap omits the waived consequence");
  assert.match(gm, new RegExp(`${occ.name} \\(waived\\)`));
  const untouched = gmRecap(d.run).undiscoveredBoons.map(b => b.name);
  assert.ok(!untouched.includes(d.run.def.actions.find(a => a.id === "gear").name), "an attempted boon is not untouched");
  for (const a of [...d.run.def.preparations, ...d.run.def.actions].filter(a => a.category === "boon" && a.required)) assert.ok(!untouched.includes(a.name), `${a.name} is an objective, not an untouched boon`);
});
