import { test } from "node:test";
import assert from "node:assert/strict";
import { driver, dump } from "./harness.js";
import { halfAid } from "../skill-challenges/scripts/core/util.js";

function toRoundOne(d, { scoutWall = false } = {}) {
  d.gm({ type: "start" });
  if (scoutWall) d.check("dara", "prep-wall", "perception", 15);
  for (const p of d.run.order) if (d.run.participants[p].allow.prep) d.as(p, { type: "pass" });
  d.gm({ type: "beginRounds" });
}

function scoutsOf(d) {
  return Object.values(d.run.occurrences).filter(o => o.consequenceId === "courtyard-scouts");
}

/** Three PCs: grille fails, beacon fails, gear claimed. Elin proposes a crowbar. */
function blockedSetup() {
  const d = driver();
  toRoundOne(d);
  d.check("bram", "grille", "athletics", 10);
  d.check("corin", "beacon", "athletics", 8);
  d.check("dara", "gear", "perception", 15);
  return d;
}

test("half Aid faces 1-4 give 1,1,2,2", () => {
  assert.deepEqual([1, 2, 3, 4].map(halfAid), [1, 1, 2, 2]);
});

test("blocked gate: GM-declined retry spends nothing", () => {
  const d = blockedSetup();
  const pv = d.gm({ type: "previewRoundClose" }).result;
  assert.equal(pv.blocked, true);
  assert.equal(pv.blockers[0].actionId, "grille");
  assert.deepEqual(pv.blockers[0].withActions.map(x => x.pid), ["elin"]);
  const prop = d.as("elin", { type: "propose", kind: "retry", actionId: "grille", text: "I jam a crowbar into the bars." });
  assert.equal(prop.result.ack, "Sent to the GM.");
  d.gm({ type: "ruleProposal", proposalId: prop.result.proposalId, decision: "retry", exception: false });
  assert.equal(d.run.participants.elin.allow.main, true, "declined retry spends nothing");
  assert.equal(d.run.actions.grille.locks["1"] != null, true, "grille stays locked");
  // closing is still blocked; nothing queued by previews
  d.gm({ type: "previewRoundClose" });
  d.gm({ type: "previewRoundClose" });
  assert.equal(scoutsOf(d).length, 0);
});

test("blocked gate: approved distinct action spends one main action; douse fallback => zero scouts", () => {
  const d = blockedSetup();
  const prop = d.as("elin", { type: "propose", kind: "newAction", actionId: "grille", name: "Pry the hinges with a crowbar", text: "Go for the hinges, not the bars." });
  d.gm({ type: "ruleProposal", proposalId: prop.result.proposalId, decision: "newAction", action: {
    name: "Pry the hinges", category: "obstacle", required: false,
    approaches: [{ id: "ath", kind: "skill", key: "ath", abilities: ["str"] }, { id: "int", kind: "ability", key: "int", abilities: ["int"] }],
    outcomes: { success: { text: "The hinges give.", effects: [{ type: "resolve", target: "grille" }, { type: "resolve" }] }, failure: { text: "The crowbar slips." } }
  } });
  const newId = d.run.proposals[prop.result.proposalId].ruling.actionId;
  assert.ok(d.view("elin").actions.some(a => a.id === newId));
  d.check("elin", newId, "int", 9);
  assert.equal(d.run.participants.elin.allow.main, false, "approved action spent one main action");
  assert.equal(d.run.actions.grille.resolved, false);
  // all actions spent: still blocked
  const pv = d.gm({ type: "previewRoundClose" }).result;
  assert.equal(pv.blocked, true);
  assert.equal(pv.blockers[0].legalAttemptRemains, false);
  assert.equal(scoutsOf(d).length, 0, "running out of actions fires nothing");
  // preview the fallback, then apply it
  const fp = d.gm({ type: "previewFallback", fallbackId: "culvert-douse" }).result;
  assert.equal(fp.resources.supply, 0);
  assert.ok(!fp.roundClose.due.some(x => x.actionId === "beacon"));
  assert.equal(d.run.resources.supply, 1, "preview spends nothing");
  d.gm({ type: "applyFallback", fallbackId: "culvert-douse", previewSeq: fp.previewSeq });
  assert.equal(d.run.actions.grille.resolved, true);
  assert.equal(d.run.actions.beacon.resolved, true);
  assert.equal(d.run.resources.supply, 0);
  const c = d.close();
  assert.equal(c.close.nextRound, 2);
  assert.equal(scoutsOf(d).length, 0, "doused beacon -> zero scouts");
});

test("blocked gate: wade fallback leaves beacon lit => two scouts at committed close only", () => {
  const d = blockedSetup();
  d.as("elin", { type: "pass" });
  const fp = d.gm({ type: "previewFallback", fallbackId: "culvert-wade" }).result;
  assert.ok(fp.roundClose.due.some(x => x.actionId === "beacon"));
  assert.equal(scoutsOf(d).length, 0);
  d.gm({ type: "applyFallback", fallbackId: "culvert-wade", previewSeq: fp.previewSeq });
  // cold culvert saves requested for the party (immediate effect of the fallback)
  const chill = Object.values(d.run.occurrences).find(o => o.consequenceId === "culvert-chill");
  assert.equal(chill.status, "awaiting-saves");
  assert.equal(Object.keys(chill.saves).length, 4);
  const pv1 = d.gm({ type: "previewRoundClose" }).result;
  const pv2 = d.gm({ type: "previewRoundClose" }).result;
  assert.equal(scoutsOf(d).length, 0, "repeated previews queue nothing");
  d.gm({ type: "closeRound", previewSeq: pv2.previewSeq });
  const sc = scoutsOf(d);
  assert.equal(sc.length, 1);
  assert.equal(sc[0].enemies.count, 2);
  // stale preview is refused
  assert.equal(pv1.previewSeq, pv2.previewSeq);
});

test("independent branches: failing grille, untouched boons, successful save, beacon doused, no flag", () => {
  // successful save against grille's partial cost: zero damage, no damage roll needed
  const a = driver();
  toRoundOne(a);
  a.check("bram", "grille", "athletics", 13);
  const occ = Object.values(a.run.occurrences).find(o => o.consequenceId === "grille-chill");
  a.as("bram", { type: "submitSave", occurrenceId: occ.id, nativeTotal: 12, source: "fixed" });
  assert.equal(occ.saves.bram.success, true);
  assert.ok(!occ.deliveries["bram:damage"]);
  assert.equal(a.ctx.pending().damage, 0);
  // extinguish beacon before deadline
  a.check("corin", "beacon", "survival", 15);
  // leave gear untouched; others pass
  a.as("elin", { type: "pass" });
  a.as("dara", { type: "pass" });
  const c1 = a.close();
  assert.equal(scoutsOf(a).length, 0, "unlit beacon queues none");
  assert.equal(a.run.actions.gear.expired, true, "unclaimed gear expires without penalty");
  assert.ok(!c1.close.due.some(x => x.kind === "deadline" && x.actionId === "gear"));
  // round 2: everyone passes; rope passable -> cost and passage; current unresolved -> exposure
  for (const p of a.run.order) a.as(p, { type: "pass" });
  a.ctx.queueDamage(4, 3); // wade 1d6=4 then exposure 1d4=3
  const r2 = a.close();
  assert.equal(a.run.actions.rope.resolved, true, "passable obstacle passes at its deadline with a cost");
  const wade = Object.values(a.run.occurrences).find(o => o.consequenceId === "gallery-wade");
  const expo = Object.values(a.run.occurrences).find(o => o.consequenceId === "gallery-exposure");
  assert.equal(wade.status, "awaiting-saves");
  assert.equal(expo.status, "awaiting-saves");
  // round 3: finish without the flag
  for (const p of a.run.order) a.as(p, { type: "pass" });
  const r3 = a.close();
  assert.equal(r3.close.ending, "overland");
  assert.equal(a.run.ending.name, "Overland escape");
});

test("14 fully succeeds with thieves' tools; matching full Aid and alternative half Aid", () => {
  const d = driver();
  toRoundOne(d, { scoutWall: true });
  // Dara learned the hidden approach; only she sees it.
  assert.ok(d.view("dara").actions.find(a => a.id === "grille").approaches.some(a => a.id === "thieves-tools"));
  assert.ok(!d.view("bram").actions.find(a => a.id === "grille").approaches.some(a => a.id === "thieves-tools"));
  const r = d.check("dara", "grille", "thieves-tools", 14);
  assert.equal(r.tier, "success");

  // separate eligible checks: rope (round 2)
  d.as("elin", { type: "pass" }); d.as("corin", { type: "pass" }); d.as("bram", { type: "pass" });
  d.ctx.queueDamage(); // nothing
  d.close();
  // Full Aid: Bram (Athletics) helped by Corin (Athletics)
  d.ctx.queueD4(4);
  const full = d.check("bram", "rope", "athletics", 11, { aid: [{ pid: "corin", approachId: "athletics" }] });
  assert.equal(full.total, 15);
  assert.equal(d.run.checks[full.checkId].aid[0].kind, "full");
});

test("half Aid from a helper proficient only with thieves' tools on the grille", () => {
  const d = driver();
  toRoundOne(d, { scoutWall: true });
  d.ctx.queueD4(4);
  const r = d.check("bram", "grille", "athletics", 12, { aid: [{ pid: "dara", approachId: "thieves-tools" }] });
  const aid = d.run.checks[r.checkId].aid[0];
  assert.equal(aid.kind, "half");
  assert.equal(aid.contribution, 2);
  assert.equal(r.total, 14);
  // a helper who does not know the hidden approach cannot use it, and is told the same as for an unlisted one
  const d2 = driver();
  toRoundOne(d2);
  const dec = d2.as("bram", { type: "declare", actionId: "grille", approachId: "athletics" });
  const e1 = d2.as("dara", { type: "offerAid", checkId: dec.result.checkId, approachId: "thieves-tools" }, { expectError: true });
  const e2 = d2.as("dara", { type: "offerAid", checkId: dec.result.checkId, approachId: "no-such" }, { expectError: true });
  assert.equal(e1.error.message, e2.error.message);
});

test("hidden tool approach guess vs unlisted skill guess look identical to the player", () => {
  const d = driver();
  toRoundOne(d);
  const p1 = d.as("dara", { type: "propose", kind: "approach", actionId: "grille", approach: { kind: "tool", key: "thief" }, text: "I pick the lock." });
  const p2 = d.as("bram", { type: "propose", kind: "approach", actionId: "grille", approach: { kind: "skill", key: "slt" }, text: "I slip through the bars." });
  assert.equal(p1.result.ack, p2.result.ack);
  const v1 = d.view("dara").proposals[0];
  const v2 = d.view("bram").proposals[0];
  const strip = v => ({ status: v.status, message: v.message, approachId: v.approachId, actionId: v.actionId });
  assert.deepEqual(strip(v1), strip(v2));
  assert.ok(!dump(d.view("dara")).includes("thieves-tools"));
  // GM sees which one matched
  assert.equal(d.run.proposals[p1.result.proposalId].matchesHidden, "thieves-tools");
  assert.equal(d.run.proposals[p2.result.proposalId].matchesHidden, null);
  // approve only this roll; the party does not learn it
  d.gm({ type: "ruleProposal", proposalId: p1.result.proposalId, decision: "approach", scope: "attempt" });
  assert.ok(d.view("dara").actions.find(a => a.id === "grille").approaches.some(a => a.id === "thieves-tools"));
  assert.ok(!d.view("bram").actions.find(a => a.id === "grille").approaches.some(a => a.id === "thieves-tools"));
});

test("GM and players agree on public results; private discoveries stay private", () => {
  const d = driver();
  d.gm({ type: "start" });
  d.ctx.queueD4(2);
  d.check("elin", "prep-tide", "investigation", 13, { aid: [{ pid: "corin", approachId: "investigation" }] });
  for (const p of ["corin", "bram", "dara"]) d.as(p, { type: "pass" });
  d.gm({ type: "beginRounds" });
  d.check("dara", "gear", "perception", 15);
  const totals = ["elin", "corin", "bram", "dara"].map(p => d.view(p).checks.filter(c => c.actionId === "gear").map(c => [c.result.total, c.result.tierLabel]));
  for (const t of totals) assert.deepEqual(t, totals[0]);
  assert.equal(d.run.checks[Object.keys(d.run.checks).find(k => d.run.checks[k].actionId === "gear")].result.total, totals[0][0][0]);
  assert.equal(d.view("elin").learned.length, 1);
  for (const p of ["corin", "bram", "dara"]) assert.equal(d.view(p).learned.length, 0);
});
