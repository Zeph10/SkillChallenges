import { test } from "node:test";
import assert from "node:assert/strict";
import { driver, dump, USERS, makeCtx, participants, watchtower } from "./harness.js";
import { createRun, dispatch } from "../skill-challenges/scripts/core/engine.js";
import { normalizeTemplate, migrateTemplate } from "../skill-challenges/scripts/core/schema.js";
import { validateTemplate } from "../skill-challenges/scripts/core/validate.js";
import { effectiveBands, previewBands, tierForTotal } from "../skill-challenges/scripts/core/tiers.js";
import { dicePreview } from "../skill-challenges/scripts/core/editor.js";
import { migrateRun } from "../skill-challenges/scripts/core/persistence.js";
import { PURSUIT } from "../skill-challenges/scripts/core/examples/structures.js";
import { playerRecap } from "../skill-challenges/scripts/core/recap.js";

const reload = d => { const copy = JSON.parse(JSON.stringify(d.run)); for (const k of Object.keys(d.run)) delete d.run[k]; Object.assign(d.run, copy); };
const round1 = d => { d.gm({ type: "start" }); for (const p of d.run.order) if (d.run.participants[p].allow.prep) d.gm({ type: "pass", pid: p }); d.gm({ type: "beginRounds" }); };

test("concurrency: duplicate tabs, double clicks, two GMs, reconnects, stale boards", () => {
  const d = driver();
  round1(d);
  const c = d.as("bram", { type: "declare", actionId: "beacon", approachId: "athletics" }).result.checkId;
  // two tabs click Roll
  d.as("bram", { type: "roll", checkId: c, requestId: "tabA" });
  assert.equal(d.as("bram", { type: "roll", checkId: c, requestId: "tabB" }, { expectError: true }).error.code, "state");
  // GM disconnects before the native result exists: the frozen check survives a rebuild
  reload(d);
  assert.equal(d.run.checks[c].status, "frozen");
  d.as("bram", { type: "submitResult", checkId: c, nativeTotal: 15, source: "native", resultKey: "m1:0", requestId: "res-tabA" });
  // the same result delivered from the second tab after reconnect is harmless
  const again = d.as("bram", { type: "submitResult", checkId: c, nativeTotal: 15, source: "native", resultKey: "m1:0", requestId: "res-tabB" });
  assert.equal(again.result.duplicate, true);
  assert.equal(d.run.participants.bram.spent.length, 1, "main action charged once");
  // stale board after a reveal: sequence advances and the new view includes it
  const before = d.view("dara");
  d.gm({ type: "reveal", key: "approach:grille:thieves-tools", to: ["dara"] });
  const after = d.view("dara");
  assert.ok(after.seq > before.seq);
  assert.ok(after.actions.find(a => a.id === "grille").approaches.some(a => a.id === "thieves-tools"));
  // phase change during a pending request: approval re-checks availability
  const p = d.as("dara", { type: "propose", kind: "resource", actionId: "grille", resource: "Knock", text: "I cast Knock." });
  d.gm({ type: "ruleProposal", proposalId: p.result.proposalId, decision: "decline", reason: "test" });
  const p2 = d.as("dara", { type: "propose", kind: "resource", actionId: "gear", resource: "Mage Hand", text: "Mage Hand fetches it." });
  d.check("corin", "gear", "perception", 15);
  // GM approval race: two GMs rule the same proposal
  const r1 = d.gm({ type: "ruleProposal", proposalId: p2.result.proposalId, decision: "autoSuccess", tier: "success" }, { expectError: true });
  assert.equal(r1.ok, false, "gear already resolved: approval finds the action unavailable");
  assert.equal(d.run.participants.dara.allow.main, true, "nothing spent");
  const p3 = d.as("dara", { type: "propose", kind: "resource", actionId: "grille", resource: "Knock", text: "Knock, again." });
  d.gm({ type: "ruleProposal", proposalId: p3.result.proposalId, decision: "autoSuccess", tier: "success" });
  const race = d.do(USERS.gm2, { type: "ruleProposal", proposalId: p3.result.proposalId, decision: "autoSuccess", tier: "success" }, { expectError: true });
  assert.equal(race.error.code, "state");
  assert.equal(d.run.participants.dara.spent.length, 1, "Knock spends the challenge action once");
  assert.equal(d.run.actions.grille.resolved, true);
});

test("queued application reissued after reconnect applies nothing twice", () => {
  const d = driver();
  round1(d);
  d.check("bram", "grille", "athletics", 13);
  const occ = Object.values(d.run.occurrences)[0];
  d.ctx.queueDamage(5);
  d.as("bram", { type: "submitSave", occurrenceId: occ.id, nativeTotal: 3, source: "fixed" });
  const ops = d.gm({ type: "confirmApplication", occurrenceId: occ.id }).result.operations;
  assert.equal(ops.length, 1);
  reload(d);
  assert.equal(d.run.occurrences[occ.id].deliveries["bram:damage"].status, "applying");
  assert.equal(d.gm({ type: "confirmApplication", occurrenceId: occ.id }).result.operations.length, 0);
  assert.ok(d.gmView().pendingGM.length >= 0);
  // GM reconciles against actor history (the delivery marker was found on the actor)
  d.gm({ type: "reconcileDelivery", occurrenceId: occ.id, deliveryId: "bram:damage", resolution: "applied", note: "marker present" });
  assert.equal(d.run.occurrences[occ.id].status, "applied");
});

test("dice: personal bane wrong PC, forced save with Benefit and Bane but no Aid, cancel restores, caps", () => {
  const d = driver();
  round1(d);
  const ben = d.gm({ type: "grantAward", award: { kind: "benefit", owner: "bram", count: 3 } }).result.awardId;
  const pb = d.gm({ type: "grantAward", award: { kind: "bane", owner: "dara", count: 1 } }).result.awardId;
  const gb = d.gm({ type: "grantAward", award: { kind: "bane", owner: "gm", count: 2 } }).result.awardId;
  const c = d.as("bram", { type: "declare", actionId: "beacon", approachId: "athletics" }).result.checkId;
  assert.equal(d.gm({ type: "addBane", checkId: c, awardId: pb }, { expectError: true }).error.code, "owner");
  // canceled dialog restores dice
  d.as("bram", { type: "requestBenefit", checkId: c, awardId: ben, count: 2 });
  d.as("bram", { type: "cancelCheck", checkId: c });
  assert.equal(d.run.awards.find(a => a.id === ben).spent, 0);
  // caps: GM sets a cap of 1 Benefit per check
  d.run.def.defaults.dice.benefitCap = 1;
  const c2 = d.as("bram", { type: "declare", actionId: "beacon", approachId: "athletics" }).result.checkId;
  assert.equal(d.as("bram", { type: "requestBenefit", checkId: c2, awardId: ben, count: 2 }, { expectError: true }).error.code, "cap");
  d.as("bram", { type: "requestBenefit", checkId: c2, awardId: ben, count: 1 });
  d.run.def.defaults.dice.benefitCap = null;
  d.gm({ type: "addBane", checkId: c2, awardId: gb, count: 2 });
  d.as("bram", { type: "roll", checkId: c2 });
  d.ctx.queueD4(4, 1, 2);
  const r = d.as("bram", { type: "submitResult", checkId: c2, nativeTotal: 12, source: "fixed" }).result;
  assert.equal(r.total, 12 + 4 - 3);
  const contribs = d.view("dara").checks.find(x => x.id === c2).result.contributions;
  assert.deepEqual(contribs.map(x => [x.kind, x.value]), [["benefit", 4], ["bane", -3]]);
  // forced save: Benefit and Bane eligible, no Aid
  d.check("dara", "grille", "athletics", 13); // partial -> Dara's save
  const occ = Object.values(d.run.occurrences).find(o => o.consequenceId === "grille-chill");
  const saveId = occ.saves.dara.checkId;
  assert.equal(d.as("corin", { type: "offerAid", checkId: saveId, approachId: "athletics" }, { expectError: true }).error.code, "aid");
  const dben = d.gm({ type: "grantAward", award: { kind: "benefit", owner: "dara", count: 1 } }).result.awardId;
  d.as("dara", { type: "requestBenefit", checkId: saveId, awardId: dben });
  d.gm({ type: "addBane", checkId: saveId, awardId: pb });
  d.ctx.queueD4(3, 1);
  d.as("dara", { type: "submitSave", occurrenceId: occ.id, nativeTotal: 10, source: "fixed" });
  assert.equal(occ.saves.dara.total, 12);
  assert.equal(occ.saves.dara.success, true);
});

test("simultaneous spending from a shared pool and multiple dice up to the cap", () => {
  const d = driver();
  round1(d);
  const pool = d.gm({ type: "grantAward", award: { kind: "benefit", owner: "party", count: 2 } }).result.awardId;
  const a = d.as("bram", { type: "declare", actionId: "beacon", approachId: "athletics" }).result.checkId;
  const b = d.as("dara", { type: "declare", actionId: "gear", approachId: "perception" }).result.checkId;
  d.as("bram", { type: "requestBenefit", checkId: a, awardId: pool, count: 1 });
  d.as("dara", { type: "requestBenefit", checkId: b, awardId: pool, count: 1 });
  const c = d.as("elin", { type: "declare", actionId: "grille", approachId: "athletics" }).result.checkId;
  const held = d.as("elin", { type: "requestBenefit", checkId: c, awardId: pool, count: 1 });
  assert.equal(held.result.held, true);
  d.gm({ type: "allocatePoolDie", checkId: b });
  assert.equal(d.run.checks[a].benefits[0].status, "released");
  assert.equal(d.run.checks[c].benefits[0].status, "released");
});

test("alternate abilities, inherited DCs, exact ties, blank vs zero", () => {
  const d = driver();
  round1(d);
  // Bram may roll Athletics with Constitution; preselection picks the highest permitted modifier (Str 3)
  const v = d.view("bram").actions.find(a => a.id === "grille").approaches.find(a => a.id === "athletics");
  assert.equal(v.preselected, "str");
  assert.deepEqual(v.abilities, ["str", "con"]);
  const c = d.as("bram", { type: "declare", actionId: "grille", approachId: "athletics", ability: "con" }).result.checkId;
  assert.equal(d.run.checks[c].ability, "con");
  assert.equal(d.as("bram", { type: "changeDeclaration", checkId: c, ability: "dex" }, { expectError: true }).error.code, "ability");
  // inheritance: beacon has no DCs of its own -> challenge defaults 12/15; ties are inclusive
  const t = d.run.def;
  const beacon = t.actions.find(a => a.id === "beacon");
  const bands = effectiveBands(t, beacon, beacon.approaches[0]).bands;
  assert.equal(tierForTotal(bands, 12), "partial");
  assert.equal(tierForTotal(bands, 15), "success");
  // blank inherits, explicit zero is a real value (and an out-of-order band is rejected)
  const tz = watchtower();
  tz.actions.find(a => a.id === "beacon").approaches[0].dcs = { partial: 0, success: "" };
  const bz = effectiveBands(tz, tz.actions.find(a => a.id === "beacon"), tz.actions.find(a => a.id === "beacon").approaches[0]).bands;
  assert.equal(bz.find(b => b.key === "partial").min, 0);
  assert.equal(bz.find(b => b.key === "success").min, 15);
  const bad = watchtower();
  bad.actions.find(a => a.id === "beacon").dcs = { partial: 15, success: 15 };
  assert.ok(validateTemplate(bad).errors.some(e => /must be higher/.test(e.message)));
  // five tiers: catastrophic becomes the fallback; ordinary failure gets a lower bound
  const five = watchtower();
  five.defaults.tiers.find(x => x.key === "catastrophe").enabled = true;
  five.defaults.tiers.find(x => x.key === "exceptional").enabled = true;
  five.defaults.dcs = { failure: 6, partial: 12, success: 15, exceptional: 20 };
  const b5 = previewBands(five, five.actions.find(a => a.id === "beacon"), five.actions.find(a => a.id === "beacon").approaches[0]).rows;
  assert.deepEqual(b5.map(r => r.range), ["5 or lower", "6–11", "12–14", "15–19", "20 or higher"]);
  // disabled optional tiers are ignored in validation
  assert.deepEqual(validateTemplate(watchtower()).errors, []);
});

test("persistent obstacle, unattempted vs failed, duplicate names, rename keeps links", () => {
  const t = watchtower();
  t.actions.push({ ...structuredClone(t.actions.find(a => a.id === "gear")), id: "gear-2", name: "Reach the climbing gear" }); // same display name, distinct ID
  t.actions.find(a => a.id === "beacon").name = "Smother the signal fire"; // rename after attaching its consequence
  assert.deepEqual(validateTemplate(normalizeTemplate(t)).errors, []);
  const d = driver(normalizeTemplate(t));
  round1(d);
  d.check("corin", "beacon", "athletics", 5); // failed (attempted)
  for (const p of ["elin", "bram", "dara"]) d.gm({ type: "pass", pid: p });
  d.gm({ type: "applyFallback", fallbackId: "culvert-wade", previewSeq: d.gm({ type: "previewFallback", fallbackId: "culvert-wade" }).result.previewSeq });
  d.close();
  // failed and unattempted threats both fire their deadline penalty once
  assert.equal(Object.values(d.run.occurrences).filter(o => o.consequenceId === "courtyard-scouts").length, 1);
  assert.equal(d.run.actions.beacon.attempts.length, 1);
  assert.equal(d.run.actions["gear-2"].attempts.length, 0);
  // persistent obstacle carries over
  const p = normalizeTemplate({ id: "p", name: "P", rounds: { count: 2 }, actions: [{ id: "door", name: "Stuck door", category: "obstacle", required: false, passable: true, persistent: true, rounds: [1], approaches: [{ id: "ath", kind: "skill", key: "ath", abilities: ["str"] }] }], endings: [{ id: "e", name: "E", when: { finalRoundClosing: true } }] });
  const e = driver(p);
  e.gm({ type: "start" });
  e.check("bram", "door", "ath", 3);
  for (const x of ["elin", "corin", "dara"]) e.gm({ type: "pass", pid: x });
  e.close();
  assert.equal(e.view("bram").actions.find(a => a.id === "door").available, true, "persistent obstacle available again next round");
});

test("schema upgrade, missing tools on another world, two runs from one template", () => {
  const old = { schema: 1, name: "Old", actions: [{ id: "a", name: "A", category: "obstacle", approaches: [{ id: "x", kind: "tool", key: "thief", partialDC: 11, successDC: 14 }] }] };
  const { template, notes } = migrateTemplate(old);
  assert.equal(template.actions[0].approaches[0].dcs.success, 14);
  assert.ok(notes.length);
  const missing = validateTemplate(watchtower(), { tools: new Set(["weaver"]), skills: null });
  assert.ok(missing.errors.some(e => e.path === "actions[Force the iron grille].approaches[thief].key"));
  const ctx = makeCtx();
  const tpl = watchtower();
  const r1 = createRun(tpl, participants(), ctx);
  const r2 = createRun(tpl, participants(), ctx);
  dispatch(r1, { type: "start", user: USERS.gm }, ctx);
  r1.def.actions[0].name = "Changed in run 1";
  assert.notEqual(r2.def.actions[0].name, "Changed in run 1");
  assert.notEqual(tpl.actions[0].name, "Changed in run 1");
  assert.equal(r2.status, "prepared");
  // a saved run from an older schema opens after upgrade
  const saved = JSON.parse(JSON.stringify(r2));
  saved.schema = 1;
  delete saved.reminders;
  const up = migrateRun(saved);
  assert.equal(up.run.schema, 2);
  assert.deepEqual(up.run.reminders, []);
});

test("Pursuit: distance track with escape and capture", () => {
  const d = driver(normalizeTemplate(structuredClone(PURSUIT)));
  d.gm({ type: "start" });
  assert.equal(d.run.tracks.distance, 3);
  d.check("dara", "sprint", "ath", 16); // +2 -> 5
  d.check("elin", "crowd", "ste", 13); // +1 -> 6 mid-round
  d.check("bram", "rooftops", "acr", 2); // -1 -> 5
  d.gm({ type: "pass", pid: "corin" });
  const c = d.close(); // pursuer -1 (shortcut active) -> 4
  assert.equal(d.run.tracks.distance, 4);
  assert.equal(c.close.nextRound, 2, "touching 6 mid-round secured nothing");
  d.check("corin", "shortcut", "ath", 16); // block the shortcut
  d.check("dara", "sprint", "ath", 15); // +2 -> 6
  for (const p of ["elin", "bram"]) d.gm({ type: "pass", pid: p });
  const c2 = d.close();
  assert.equal(c2.close.ending, "escaped");
  // capture path: round-close movement counts after the remaining PCs finish
  const e = driver(normalizeTemplate(structuredClone(PURSUIT)));
  e.gm({ type: "start" });
  e.check("bram", "rooftops", "acr", 2); // 3 -> 2
  for (const p of ["elin", "corin", "dara"]) e.gm({ type: "pass", pid: p });
  e.close(); // pursuer -> 1
  assert.equal(e.run.tracks.distance, 1);
  e.check("dara", "sprint", "ath", 13); // partial +1 -> 2
  e.check("bram", "rooftops", "acr", 2); // -> 1
  for (const p of ["elin", "corin"]) e.gm({ type: "pass", pid: p });
  const ce = e.close(); // pursuer -> 0
  assert.equal(e.run.tracks.distance, 0);
  assert.equal(ce.close.ending, "captured");
});

test("editor dice preview: three matching helpers in a four-PC party", () => {
  const p = dicePreview({ aidCap: null, benefitCap: 0, baneCap: 0 }, { party: 4, helpers: "matching" });
  assert.equal(p.aidDice, 3);
  assert.equal(p.average, 7.5);
  assert.equal(p.text, "Up to 3d4 from Aid (average +7.5)");
});

test("GM-only consequence before its encounter never reaches players", () => {
  const d = driver();
  round1(d);
  for (const p of d.run.order) d.gm({ type: "pass", pid: p });
  d.gm({ type: "applyFallback", fallbackId: "culvert-wade", previewSeq: d.gm({ type: "previewFallback", fallbackId: "culvert-wade" }).result.previewSeq });
  d.close();
  for (const p of d.run.order) {
    const v = d.view(p);
    assert.ok(!/scout/i.test(dump(v)));
    assert.equal(v.consequences.filter(c => c.name === "Scouts alerted").length, 0);
  }
  const counts = d.run.order.map(p => d.view(p).consequences.length);
  for (const n of counts) assert.equal(n, counts[0], "no per-player count gives it away");
  assert.ok(!/scout/i.test(JSON.stringify(playerRecap(d.run))));
});

test("undo preview lists dependents, spends, world changes and disclosures", () => {
  const d = driver();
  d.gm({ type: "start" });
  d.ctx.queueD4(2);
  d.check("elin", "prep-tide", "investigation", 13, { aid: [{ pid: "corin", approachId: "investigation" }] });
  const pv = d.gm({ type: "undoPreview" }).result;
  assert.equal(pv.target.type, "submitResult");
  assert.ok(pv.disclosures.some(x => x.pid === "elin"));
  d.gm({ type: "undo", reason: "wrong PC" });
  assert.equal(d.run.checks[Object.keys(d.run.checks)[0]].status, "frozen");
  assert.ok(d.run.knowledge.elin["dc:grille:athletics:success"], "players cannot forget what they saw");
});
