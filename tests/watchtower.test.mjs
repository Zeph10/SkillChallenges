import { test } from "node:test";
import assert from "node:assert/strict";
import { driver, dump, USERS } from "./harness.js";
import { playerRecap, gmRecap, recapText } from "../skill-challenges/scripts/core/recap.js";
import { previewBands, effectiveBands, tierForTotal } from "../skill-challenges/scripts/core/tiers.js";
import { findAction } from "../skill-challenges/scripts/core/schema.js";
import { validateTemplate } from "../skill-challenges/scripts/core/validate.js";
import { watchtower } from "./harness.js";

function startToRoundOne(d) {
  d.gm({ type: "start" });
  // Preparation: Elin studies the tide marks; Corin helps with shared Investigation, then passes his own preparation.
  d.ctx.queueD4(2);
  const prep = d.check("elin", "prep-tide", "investigation", 13, { aid: [{ pid: "corin", approachId: "investigation" }] });
  assert.equal(prep.tier, "success");
  d.as("corin", { type: "pass" });
  d.as("bram", { type: "pass" });
  d.as("dara", { type: "pass" });
  d.gm({ type: "beginRounds" });
  return prep;
}

test("template validates cleanly", () => {
  const v = validateTemplate(watchtower(), { participants: 4 });
  assert.deepEqual(v.errors, []);
});

test("threshold boundaries for the grille", () => {
  const def = watchtower();
  const grille = findAction(def, "grille");
  const ath = grille.approaches.find(a => a.id === "athletics");
  const tools = grille.approaches.find(a => a.id === "thieves-tools");
  const bA = effectiveBands(def, grille, ath).bands;
  const bT = effectiveBands(def, grille, tools).bands;
  assert.equal(tierForTotal(bA, 14), "partial");
  assert.equal(tierForTotal(bT, 14), "success");
  assert.equal(tierForTotal(bA, 11), "failure");
  assert.equal(tierForTotal(bA, 12), "partial");
  assert.equal(tierForTotal(bA, 16), "success");
  const pv = previewBands(def, grille, ath).rows.map(r => r.range);
  assert.deepEqual(pv, ["11 or lower", "12–15", "16 or higher"]);
});

test("Flooded Watchtower walkthrough, start to resolution and courtyard", () => {
  const d = driver();
  startToRoundOne(d);

  // Only Elin sees the grille's Athletics success DC.
  const ev = d.view("elin");
  const evGrille = ev.actions.find(a => a.id === "grille");
  assert.equal(evGrille.approaches.find(a => a.id === "athletics").dcs.find(b => b.key === "success").dc, 16);
  for (const pid of ["corin", "bram", "dara"]) {
    const g = d.view(pid).actions.find(a => a.id === "grille");
    assert.equal(g.approaches.find(a => a.id === "athletics").dcs.find(b => b.key === "success").dc, null);
  }
  // All four begin round one with main action and fresh Aid, including Corin.
  assert.equal(d.run.round, 1);
  for (const pid of d.run.order) {
    assert.equal(d.run.participants[pid].allow.main, true, pid);
    assert.equal(d.run.participants[pid].allow.aid, true, pid);
  }
  // Hidden tool approach not offered to anyone yet.
  assert.ok(!dump(d.view("bram")).includes("thieves-tools"));

  // Round one: Bram leads with Athletics at 11 before Aid; Corin helps with matching Athletics, rolls 3.
  d.ctx.queueD4(3);
  const bram = d.check("bram", "grille", "athletics", 11, { aid: [{ pid: "corin", approachId: "athletics" }] });
  assert.equal(bram.total, 14);
  assert.equal(bram.tier, "partial");
  assert.equal(d.run.actions.grille.resolved, true, "partial opens the gate");
  assert.equal(d.run.participants.corin.allow.main, true, "Aid consumed no main action");
  assert.equal(d.run.participants.corin.allow.aid, false);
  // grille cannot be attempted twice in the phase
  const again = d.as("dara", { type: "declare", actionId: "grille", approachId: "athletics" }, { expectError: true });
  assert.equal(again.ok, false);

  // Bram is prompted for a DC 12 Constitution save
  const occ = Object.values(d.run.occurrences).find(o => o.consequenceId === "grille-chill");
  assert.equal(occ.status, "awaiting-saves");
  assert.equal(d.view("bram").saves[0].dc, 12);
  // damage 1d6 rolls 4 once (rolled when the last save is in)
  d.ctx.queueDamage(4);
  d.as("bram", { type: "submitSave", occurrenceId: occ.id, nativeTotal: 9, source: "fixed" });
  assert.equal(occ.status, "awaiting-confirmation");
  assert.equal(occ.deliveries["bram:damage"].value, 4);
  const conf = d.gm({ type: "confirmApplication", occurrenceId: occ.id }).result;
  assert.equal(conf.operations.length, 1);
  // second click (or second GM) produces nothing
  const conf2 = d.do(USERS.gm2, { type: "confirmApplication", occurrenceId: occ.id }).result;
  assert.equal(conf2.operations?.length ?? 0, 0);
  d.gm({ type: "recordDelivery", occurrenceId: occ.id, deliveryId: "bram:damage", status: "applied", detail: { amount: 4 } });
  assert.equal(occ.status, "applied");

  // Dara finds the gear
  d.check("dara", "gear", "perception", 15);
  assert.ok(d.run.items.some(i => i.name === "Dry climbing gear"));
  d.as("elin", { type: "pass" });
  d.as("corin", { type: "pass" });
  // Nobody attempts the beacon. Preview does not queue scouts.
  const pv = d.gm({ type: "previewRoundClose" }).result;
  assert.ok(pv.due.some(x => x.actionId === "beacon"));
  assert.equal(Object.values(d.run.occurrences).filter(o => o.consequenceId === "courtyard-scouts").length, 0, "preview queues nothing");
  d.gm({ type: "closeRound", previewSeq: pv.previewSeq });
  const scouts = Object.values(d.run.occurrences).filter(o => o.consequenceId === "courtyard-scouts");
  assert.equal(scouts.length, 1);
  assert.equal(scouts[0].status, "pending");
  for (const pid of d.run.order) assert.ok(!dump(d.view(pid)).match(/scout/i), `scouts hidden from ${pid}`);
  assert.equal(d.run.round, 2);

  // Round two
  d.ctx.queueD4(3);
  const rope = d.check("bram", "rope", "athletics", 13, { aid: [{ pid: "elin", approachId: "weavers-tools" }] });
  assert.equal(rope.total, 15);
  assert.equal(rope.tier, "success");
  const ropeCheck = d.run.checks[rope.checkId];
  assert.equal(ropeCheck.aid[0].face, 3);
  assert.equal(ropeCheck.aid[0].contribution, 2);
  assert.equal(ropeCheck.aid[0].kind, "half");
  // raw face displayed to eligible viewers
  const cv = d.view("dara").checks.find(c => c.id === rope.checkId);
  assert.equal(cv.aid[0].face, 3);
  assert.equal(cv.aid[0].contribution, 2);
  d.check("corin", "lookout", "athletics", 15);
  d.check("dara", "chart", "investigation", 10);
  d.check("elin", "current", "nature", 15);
  assert.equal(d.run.flags.lookoutRescued, true);
  assert.equal(d.run.actions.chart.expired, true);
  assert.equal(d.run.actions.current.resolved, true);
  const r2 = d.close();
  assert.ok(!r2.preview.due.some(x => x.actionId === "current"), "diverted current prevents exposure");
  assert.ok(!Object.values(d.run.occurrences).some(o => o.consequenceId === "gallery-exposure"));
  assert.equal(d.run.round, 3);

  // Round three: Dara raises the flag exactly at the full-success threshold; others pass.
  d.as("bram", { type: "pass" });
  d.as("corin", { type: "pass" });
  d.as("elin", { type: "pass" });
  const flag = d.check("dara", "flag", "athletics", 15);
  assert.equal(flag.tier, "success");
  const r3 = d.close();
  assert.equal(r3.close.ending, "ferry");
  assert.equal(d.run.status, "resolved");

  const pr = playerRecap(d.run, { party: true });
  const prText = recapText(pr);
  assert.match(prText, /ferry/i);
  assert.match(prText, /lookout you rescued can testify/i);
  assert.match(prText, /Dry climbing gear/);
  assert.ok(!/scout/i.test(JSON.stringify(pr)), "player recap has no scouts");
  const gr = gmRecap(d.run);
  assert.match(recapText(gr, { gm: true }), /Scouts alerted/);

  // Courtyard combat: bind the scouts, interrupt after one placement, reconnect.
  const sc = scouts[0];
  d.gm({ type: "bindOccurrence", occurrenceId: sc.id, combatId: "combat1", sceneId: "courtyard" });
  const ops = d.gm({ type: "confirmApplication", occurrenceId: sc.id }).result.operations;
  assert.equal(ops.length, 2);
  // world: scout 1 placed, then interruption before recording
  const world = new Set(["spawn:1"]);
  // reopen board: confirm again yields nothing (both in flight)
  assert.equal(d.gm({ type: "confirmApplication", occurrenceId: sc.id }).ok, true);
  assert.equal(sc.deliveries["spawn:1"].status, "applying");
  // reconcile against the scene: slot 1 exists -> applied; slot 2 missing -> retry
  for (const slot of ["spawn:1", "spawn:2"]) {
    d.gm({ type: "reconcileDelivery", occurrenceId: sc.id, deliveryId: slot, resolution: world.has(slot) ? "applied" : "retry" });
  }
  const ops2 = d.gm({ type: "confirmApplication", occurrenceId: sc.id }).result.operations;
  assert.deepEqual(ops2.map(o => o.deliveryId), ["spawn:2"]);
  world.add("spawn:2");
  d.gm({ type: "recordDelivery", occurrenceId: sc.id, deliveryId: "spawn:2", status: "applied" });
  assert.equal(sc.status, "applied");
  assert.equal(world.size, 2);
  const ops3 = d.gm({ type: "confirmApplication", occurrenceId: sc.id }).result;
  assert.equal(ops3.operations.length, 0, "zero additional spawns after reopening");
  assert.equal(d.ctx.pending().d4, 0);
});
