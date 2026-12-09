import { test } from "node:test";
import assert from "node:assert/strict";
import { driver, dump, USERS, makeCtx, participants, watchtower, PCS } from "./harness.js";
import { createRun, dispatch } from "../skill-challenges/scripts/core/engine.js";
import { normalizeTemplate, migrateTemplate } from "../skill-challenges/scripts/core/schema.js";
import { validateTemplate } from "../skill-challenges/scripts/core/validate.js";
import { effectiveBands } from "../skill-challenges/scripts/core/tiers.js";
import { projectForPC } from "../skill-challenges/scripts/core/projection.js";
import { playerRecap } from "../skill-challenges/scripts/core/recap.js";
import { PURSUIT, INFILTRATION, FIND_ITEM } from "../skill-challenges/scripts/core/examples/structures.js";

const round1 = d => { d.gm({ type: "start" }); for (const p of d.run.order) if (d.run.participants[p].allow.prep) d.gm({ type: "pass", pid: p }); d.gm({ type: "beginRounds" }); };
const reload = d => { const copy = JSON.parse(JSON.stringify(d.run)); for (const k of Object.keys(d.run)) delete d.run[k]; Object.assign(d.run, copy); };

/** A small lab template for scenarios the watchtower does not cover. */
function lab(extra = {}) {
  return normalizeTemplate({
    id: "lab", name: "Lab", rounds: { count: 3 },
    preparations: [{ id: "prep-train", name: "Train", approaches: [{ id: "ath", kind: "skill", key: "ath", abilities: ["str"] }],
      outcomes: { success: { effects: [{ type: "advantage", to: "self", scope: { actionId: "wall" } }] } } }],
    actions: [
      { id: "wall", name: "Climb the wall", category: "obstacle", required: false, passable: true, rounds: "all", approaches: [{ id: "ath", kind: "skill", key: "ath", abilities: ["str", "con"] }, { id: "acr", kind: "skill", key: "acr", abilities: ["dex"] }, { id: "thief", kind: "tool", key: "thief", abilities: ["dex"] }] },
      { id: "door", name: "Open the door", category: "obstacle", required: false, passable: true, rounds: "all", approaches: [{ id: "ath", kind: "skill", key: "ath", abilities: ["str"] }],
        outcomes: { partial: { effects: [{ type: "cost", mandatory: false, who: "lead", consequence: "bruise", then: [{ type: "resolve" }] }] } } },
      { id: "hydra", name: "The two-headed snake", category: "threat", required: false, stages: 2, rounds: "all", approaches: [{ id: "ath", kind: "skill", key: "ath", abilities: ["str"] }],
        outcomes: { partial: { effects: [{ type: "stage" }] }, success: { effects: [{ type: "stage" }] } } },
      { id: "haul", name: "Haul the boat", category: "obstacle", required: false, rounds: "all", group: { qualify: ["partial", "success"], percent: 50 }, approaches: [{ id: "ath", kind: "skill", key: "ath", abilities: ["str"] }, { id: "acr", kind: "skill", key: "acr", abilities: ["dex"] }, { id: "inv", kind: "skill", key: "inv", abilities: ["int"] }],
        outcomes: { success: { effects: [{ type: "resolve" }] } } },
      { id: "secret", name: "A secret passage", category: "boon", hidden: true, rounds: "all", approaches: [{ id: "inv", kind: "skill", key: "inv", abilities: ["int"] }] }
    ],
    tracks: [{ id: "p", name: "Progress", min: 0, max: 5, start: 0 }, { id: "q", name: "Overflow", min: 0, max: 10, start: 0 }],
    consequences: [
      { id: "bruise", name: "Bruised", targets: "lead", timing: "immediate", damage: { formula: "1d4", type: "bludgeoning" }, requireActualLoss: true },
      { id: "curse", name: "Lingering curse", targets: "party", timing: { round: 2 }, save: { ability: "wis", dc: 13, onSuccess: "half" }, damage: { formula: "2d6", type: "necrotic", shared: true }, visibility: "public" },
      { id: "gmonly", name: "Ambushers", targets: "encounter", timing: "encounter", encounter: "Bridge fight", visibility: "gm", enemies: { actorName: "Bandit", count: 1 } }
    ],
    texts: [{ id: "clue", title: "Scratched map", text: "The passage is behind the third barrel." }],
    endings: [{ id: "done", name: "Done", priority: 10, when: { finalRoundClosing: true } }],
    ...extra
  });
}

test("contested action: both claims survive refresh; no charge; replay cannot reopen", () => {
  const d = driver();
  round1(d);
  const a = d.as("bram", { type: "declare", actionId: "grille", approachId: "athletics", requestId: "claim-bram" });
  const b = d.as("corin", { type: "declare", actionId: "grille", approachId: "athletics", requestId: "claim-corin" });
  assert.equal(b.result.contested, true);
  reload(d);
  assert.equal(d.run.checks[a.result.checkId].status, "contested");
  assert.equal(d.run.checks[b.result.checkId].status, "contested");
  assert.equal(d.run.participants.bram.allow.main, true);
  assert.equal(d.run.participants.corin.allow.main, true);
  const r = d.as("bram", { type: "roll", checkId: a.result.checkId }, { expectError: true });
  assert.equal(r.error.code, "contested");
  d.gm({ type: "resolveContest", checkId: a.result.checkId });
  assert.equal(d.run.checks[b.result.checkId].status, "superseded");
  d.as("bram", { type: "roll", checkId: a.result.checkId });
  d.as("bram", { type: "submitResult", checkId: a.result.checkId, nativeTotal: 10, source: "fixed" });
  // replaying either original request returns the stored result and cannot reopen the grille
  const replay = d.as("corin", { type: "declare", actionId: "grille", approachId: "athletics", requestId: "claim-corin" });
  assert.equal(replay.replay, true);
  const late = d.as("dara", { type: "declare", actionId: "grille", approachId: "athletics" });
  assert.equal(late.result.rejected, true);
  assert.equal(late.result.recorded.total, 10);
  assert.equal(d.run.participants.corin.allow.main, true);
});

test("phase return: pass, wait, consequences, holder returns to a main action", () => {
  const d = driver();
  round1(d);
  d.ctx.queueD4(2);
  d.check("bram", "beacon", "athletics", 14, { aid: [{ pid: "corin", approachId: "athletics" }] }); // 16 success
  d.as("elin", { type: "pass" });
  d.as("dara", { type: "wait" });
  d.gm({ type: "openConsequences" });
  assert.equal(d.view("dara").me.readiness, "waiting");
  // no eligible response: Dara takes her still-open main action
  const g = d.check("dara", "gear", "perception", 15);
  assert.equal(g.tier, "success");
  assert.equal(d.run.round, 1);
  assert.equal(d.run.participants.corin.allow.aid, false, "spent Aid stays spent");
  assert.equal(d.run.actions.beacon.resolved, true);
  assert.equal(d.run.actions.beacon.attempts.length, 1);
  // all pass does not silently advance
  assert.equal(d.run.phase, "consequences");
});

test("roster: two PCs one owner, shared PC, familiar, down/recover, disconnect with claim", () => {
  const d = driver();
  d.gm({ type: "setParticipant", pid: "corin", owners: ["ann"] }); // Ann plays Elin and Corin
  d.gm({ type: "setParticipant", pid: "bram", owners: ["cat", "dee"] }); // shared
  round1(d);
  // Ann may act for either PC but knowledge is per PC
  const ann = USERS.ann;
  const dc = d.do(ann, { type: "declare", pid: "corin", actionId: "beacon", approachId: "athletics", via: "Owl familiar spots the brazier" });
  assert.equal(d.run.checks[dc.result.checkId].via, "Owl familiar spots the brazier");
  d.do(ann, { type: "roll", checkId: dc.result.checkId });
  d.do(ann, { type: "submitResult", checkId: dc.result.checkId, nativeTotal: 9, source: "fixed" });
  // familiar did not get its own action; only PCs are participants
  assert.deepEqual(d.run.order, ["elin", "corin", "bram", "dara"]);
  // either owner of Bram may act
  d.do(USERS.dee, { type: "wait", pid: "bram" });
  d.do(USERS.cat, { type: "pass", pid: "bram" });
  // a PC drops and recovers: GM chooses eligibility and remaining allowance; past spends preserved
  d.gm({ type: "setParticipant", pid: "corin", condition: "down", reason: "dropped to 0 HP" });
  assert.equal(d.view("corin").me.canAct, false);
  d.gm({ type: "setParticipant", pid: "corin", condition: "active", main: false, aid: true, reason: "recovered; already acted" });
  assert.equal(d.run.participants.corin.spent.length, 1);
  // Dara claims and disconnects; GM keeps the claim and rolls for her
  const dd = d.as("dara", { type: "declare", actionId: "gear", approachId: "perception" });
  reload(d);
  d.gm({ type: "roll", checkId: dd.result.checkId });
  d.gm({ type: "submitResult", checkId: dd.result.checkId, nativeTotal: 15, source: "manual" });
  // ownership handover keeps spent allowances
  d.gm({ type: "syncOwners", owners: { dara: ["ben"] } });
  reload(d);
  assert.equal(d.run.participants.dara.allow.main, false);
  assert.deepEqual(d.run.participants.dara.owners, ["ben"]);
  // replacement token can't refresh a spent allowance
  d.gm({ type: "associateToken", pid: "dara", tokenUuid: "Scene.x.Token.wildshape" });
  assert.equal(d.run.participants.dara.allow.main, false);
});

test("contested party die; GM allocates; native reroll keeps faces; one die charged", () => {
  const d = driver(lab());
  round1(d);
  const award = d.gm({ type: "grantAward", award: { kind: "benefit", owner: "party", count: 1 } }).result.awardId;
  const a = d.as("bram", { type: "declare", actionId: "wall", approachId: "ath" }).result.checkId;
  const b = d.as("dara", { type: "declare", actionId: "door", approachId: "ath" }).result.checkId;
  d.as("bram", { type: "requestBenefit", checkId: a, awardId: award });
  const held = d.as("dara", { type: "requestBenefit", checkId: b, awardId: award });
  assert.equal(held.result.held, true);
  assert.equal(d.as("bram", { type: "roll", checkId: a }, { expectError: true }).error.code, "pool");
  d.gm({ type: "allocatePoolDie", checkId: a });
  // B continues without the die
  d.as("dara", { type: "roll", checkId: b });
  d.as("dara", { type: "submitResult", checkId: b, nativeTotal: 15, source: "fixed" });
  // A rolls with the hold, then a native reroll
  d.as("bram", { type: "requestHold", checkId: a, value: true });
  d.as("bram", { type: "roll", checkId: a });
  d.ctx.queueD4(3);
  const r = d.as("bram", { type: "submitResult", checkId: a, nativeTotal: 9, source: "fixed" });
  assert.equal(r.result.held, true);
  assert.equal(d.view("bram").checks.find(c => c.id === a).result.tier, null, "tier withheld during hold");
  d.as("bram", { type: "nativeReroll", checkId: a, nativeTotal: 13, feature: "Lucky" });
  const fin = d.as("bram", { type: "finalize", checkId: a }).result;
  assert.equal(fin.total, 16);
  const aw = d.run.awards.find(x => x.id === award);
  assert.equal(aw.spent, 1);
  assert.deepEqual(d.run.checks[a].benefits[0].faces, [3]);
  assert.equal(d.ctx.pending().d4, 0);
});

test("proficiency kinds for Aid, GM veto, blind check privacy", () => {
  const pcs = structuredClone(PCS);
  pcs.corin.skills.ath = 2; // expertise
  pcs.elin.skills.acr = 0.5; // qualifying half proficiency (e.g. Jack of All Trades) on an alternative approach
  pcs.dara.skills = { prc: 1 }; // only a flat bonus to Athletics: multiplier 0
  const t = lab();
  t.actions.find(a => a.id === "wall").rollVisibility = "blind";
  const ctx = makeCtx({ pcs });
  const run = createRun(t, participants(), ctx);
  let n = 0;
  const go = (user, cmd) => dispatch(run, { requestId: `r${++n}`, user, ...cmd }, ctx);
  go(USERS.gm, { type: "start" });
  for (const p of run.order) go(USERS[{ elin: "ann", corin: "ben", bram: "cat", dara: "dee" }[p]], { type: "pass", pid: p });
  go(USERS.gm, { type: "beginRounds" });
  // flat bonus only: on a public check
  const pub = go(USERS.cat, { type: "declare", pid: "bram", actionId: "door", approachId: "ath" }).result.checkId;
  const flat = go(USERS.dee, { type: "offerAid", pid: "dara", checkId: pub, approachId: "ath" });
  assert.equal(flat.ok, false, "flat bonus is not proficiency");
  assert.match(flat.error.message, /proficiency/);
  go(USERS.cat, { type: "cancelCheck", pid: "bram", checkId: pub });
  const c = go(USERS.cat, { type: "declare", pid: "bram", actionId: "wall", approachId: "ath" }).result.checkId;
  go(USERS.cat, { type: "inviteToCheck", pid: "bram", checkId: c, pids: ["corin", "elin"] });
  assert.equal(go(USERS.ben, { type: "offerAid", pid: "corin", checkId: c, approachId: "ath" }).result.kind, "full", "expertise");
  assert.equal(go(USERS.ann, { type: "offerAid", pid: "elin", checkId: c, approachId: "acr" }).result.kind, "half", "half prof on alternative");
  assert.equal(go(USERS.ann, { type: "offerAid", pid: "elin", checkId: c, approachId: "ath" }).ok, false, "half prof never matches");
  assert.equal(go(USERS.dee, { type: "offerAid", pid: "dara", checkId: c, approachId: "ath" }).error.code, "unknown", "uninvited players cannot see a blind check");
  // fictionally impossible: GM veto
  go(USERS.gm, { type: "vetoAid", checkId: c, pid: "elin", reason: "She is on the other side of the river." });
  assert.equal(run.checks[c].aid.find(a => a.pid === "elin").status, "released");
  // blind check: unrelated players see neither the pending status nor declarations
  for (const p of ["dara"]) {
    const v = projectForPC(run, ctx, p);
    assert.ok(!v.checks.some(x => x.id === c));
    assert.ok(v.actions.find(a => a.id === "wall").claimedBy.length === 0);
  }
});

test("choose when to spend preparation advantage", () => {
  const d = driver(lab());
  d.gm({ type: "start" });
  d.check("bram", "prep-train", "ath", 16);
  for (const p of ["elin", "corin", "dara"]) d.as(p, { type: "pass" });
  d.gm({ type: "beginRounds" });
  const adv = d.run.awards.find(a => a.kind === "advantage");
  // retain: native roll mode unaffected by the reward (another advantage source is the sheet's business)
  let c = d.as("bram", { type: "declare", actionId: "wall", approachId: "ath" }).result.checkId;
  let rr = d.as("bram", { type: "roll", checkId: c }).result.rollRequest;
  assert.equal(rr.advantage, false);
  d.as("bram", { type: "rollAborted", checkId: c });
  // elect, but cancel: not consumed
  d.as("bram", { type: "electAdvantage", checkId: c, awardId: adv.id });
  rr = d.as("bram", { type: "roll", checkId: c }).result.rollRequest;
  assert.equal(rr.advantage, true);
  d.as("bram", { type: "rollAborted", checkId: c });
  d.as("bram", { type: "cancelCheck", checkId: c });
  assert.equal(adv.status, "active");
  // elect and complete: consumed
  c = d.as("bram", { type: "declare", actionId: "wall", approachId: "ath" }).result.checkId;
  d.as("bram", { type: "electAdvantage", checkId: c, awardId: adv.id });
  d.as("bram", { type: "roll", checkId: c });
  d.as("bram", { type: "submitResult", checkId: c, nativeTotal: 15, source: "fixed" });
  assert.equal(adv.status, "spent");
});

test("closing: objective done with boon open; alarm fills; tie at top priority; retreat fires only selected penalties", () => {
  const tpl = normalizeTemplate({ ...structuredClone(INFILTRATION) });
  tpl.endings.find(e => e.id === "vault").priority = 30; // tie with alarm
  const d = driver(tpl);
  d.gm({ type: "start" });
  d.check("dara", "doors", "thief", 20); // access +2
  d.check("bram", "bluff", "dec", 5); // alarm +2
  d.as("elin", { type: "pass" });
  d.as("corin", { type: "pass" });
  d.close();
  d.check("dara", "doors", "thief", 20); // access 4
  d.check("bram", "bluff", "dec", 5); // alarm 4
  d.check("elin", "ledger", "inv", 15); // boon
  d.as("corin", { type: "pass" });
  d.close();
  d.check("dara", "doors", "thief", 13); // partial: access 5, alarm 5
  // another PC may still attempt an open boon after the objective is met
  assert.ok(d.view("corin").actions.find(a => a.id === "bluff").available);
  d.as("corin", { type: "pass" }); d.as("bram", { type: "pass" }); d.as("elin", { type: "pass" });
  // seen (40) beats both; drop it to force a tie between alarm (30) and vault (30)
  d.run.def.endings = d.run.def.endings.filter(e => e.id !== "seen");
  const c = d.close();
  assert.deepEqual(c.close.choose.sort(), ["alarm", "vault"]);
  assert.equal(d.run.status, "active");
  d.gm({ type: "chooseEnding", endingId: "vault" });
  assert.equal(d.run.ending.id, "vault");

  // retreat from the same starting snapshot: only the selected penalties fire
  const w = driver();
  round1(w);
  const pe = w.gm({ type: "previewEndEarly" }).result;
  assert.ok(pe.penalties.some(p => p.actionId === "beacon"));
  assert.ok(pe.penalties.some(p => p.actionId === "current"));
  w.gm({ type: "endEarly", endingId: "retreat", fire: ["beacon"] });
  assert.equal(Object.values(w.run.occurrences).filter(o => o.consequenceId === "courtyard-scouts").length, 1);
  assert.equal(Object.values(w.run.occurrences).filter(o => o.consequenceId === "gallery-exposure").length, 0);
});

test("stages, declined cost, capped progress with and without carry", () => {
  const d = driver(lab());
  round1(d);
  d.check("bram", "hydra", "ath", 16);
  assert.equal(d.run.actions.hydra.stage, 1);
  // stage two opens next round even with unused actions
  const v = d.view("dara").actions.find(a => a.id === "hydra");
  assert.equal(v.available, false);
  // declined offered cost: action spent, obstacle remains
  d.check("dara", "door", "ath", 13);
  const cost = Object.values(d.run.costs)[0];
  assert.equal(cost.status, "offered");
  assert.equal(d.view("dara").costs.length, 1);
  d.as("dara", { type: "decideCost", costId: cost.id, accept: false });
  assert.equal(d.run.actions.door.resolved, false);
  assert.equal(d.run.participants.dara.allow.main, false);
  for (const p of ["elin", "corin"]) d.as(p, { type: "pass" });
  d.close();
  assert.equal(d.view("dara").actions.find(a => a.id === "hydra").available, true);
  // capped track: default excess stops at the cap; explicit carry moves it
  d.gm({ type: "quickAdd", kind: "action", data: { id: "push", name: "Push", category: "boon", approaches: [{ id: "ath", kind: "skill", key: "ath", abilities: ["str"] }], outcomes: { success: { effects: [{ type: "track", track: "p", delta: 7 }] } } } });
  d.check("bram", "push", "ath", 15);
  assert.equal(d.run.tracks.p, 5);
  assert.equal(d.run.tracks.q, 0);
  d.run.def.tracks.find(t => t.id === "p").carryTo = "q";
  d.gm({ type: "quickAdd", kind: "action", data: { id: "push2", name: "Push again", category: "boon", approaches: [{ id: "ath", kind: "skill", key: "ath", abilities: ["str"] }], outcomes: { success: { effects: [{ type: "track", track: "p", delta: 2 }] } } } });
  d.check("dara", "push2", "ath", 15);
  assert.equal(d.run.tracks.p, 5);
  assert.equal(d.run.tracks.q, 2);
});

test("repeated hazard: two-pulse limit, harmless replay, unbounded cycle pauses", () => {
  const t = lab({
    triggers: [
      { id: "pulse", name: "Pulse", round: "each", repeat: "perRound", limit: 2, effects: [{ type: "track", track: "q", delta: 1 }] },
      { id: "A", name: "A", round: 1, repeat: "once", effects: [{ type: "trigger", ref: "B" }] },
      { id: "B", name: "B", repeat: "perRound", round: 99, when: { always: true }, effects: [{ type: "track", track: "p", delta: 1 }, { type: "trigger", ref: "C" }] },
      { id: "C", name: "C", repeat: "perRound", round: 99, when: { always: true }, effects: [{ type: "trigger", ref: "B" }] }
    ]
  });
  const d = driver(t);
  round1(d);
  for (const p of d.run.order) d.as(p, { type: "pass" });
  const pv = d.gm({ type: "previewRoundClose" }).result;
  const res = d.gm({ type: "closeRound", previewSeq: pv.previewSeq, requestId: "close-r1" });
  assert.equal(d.run.tracks.q, 1);
  assert.ok(d.run.pendingCycle, "cycle detected");
  assert.equal(d.run.tracks.p, 1, "chain stopped at its last committed occurrence");
  reload(d);
  const again = d.gm({ type: "closeRound", previewSeq: pv.previewSeq, requestId: "close-r1" });
  assert.equal(again.replay, true);
  assert.equal(d.run.tracks.q, 1);
  for (const p of d.run.order) d.as(p, { type: "pass" });
  d.close();
  for (const p of d.run.order) d.as(p, { type: "pass" });
  d.close();
  assert.equal(d.run.tracks.q, 2, "limit of two pulses");
});

test("delayed party curse keeps original identities; shared vs separate damage; no double application", () => {
  const t = lab();
  t.actions.find(a => a.id === "wall").outcomes.failure = { effects: [{ type: "consequence", ref: "curse" }] };
  const d = driver(t);
  round1(d);
  d.check("bram", "wall", "ath", 3);
  const curse = Object.values(d.run.occurrences)[0];
  assert.deepEqual(curse.targets.map(x => x.pid), ["elin", "corin", "bram", "dara"]);
  d.gm({ type: "setParticipant", pid: "corin", eligible: false, reason: "left the party" });
  d.gm({ type: "addParticipant", participant: { id: "fenn", name: "Fenn", owners: [] }, main: true, aid: true });
  for (const p of ["elin", "dara", "fenn"]) d.as(p, { type: "pass" });
  d.close();
  assert.equal(curse.status, "scheduled");
  for (const p of ["elin", "bram", "dara", "fenn"]) d.as(p, { type: "pass" });
  d.close(); // round 2 closes: curse due
  assert.equal(curse.status, "awaiting-saves");
  assert.deepEqual(Object.keys(curse.saves), ["elin", "corin", "bram", "dara"]);
  // the departed target is shown for reconciliation; GM keeps Corin
  d.gm({ type: "reconcileTargets", occurrenceId: curse.id, pid: "corin", action: "keep" });
  d.ctx.queueDamage(8);
  for (const [p, total] of [["elin", 15], ["corin", 5], ["bram", 13], ["dara", 2]]) d.gm({ type: "submitSave", occurrenceId: curse.id, pid: p, nativeTotal: total, source: "manual" });
  const vals = Object.fromEntries(Object.values(curse.deliveries).map(x => [x.pid, x.value]));
  assert.deepEqual(vals, { elin: 4, corin: 8, bram: 4, dara: 8 }, "one shared roll, separate saves");
  const ops = d.gm({ type: "confirmApplication", occurrenceId: curse.id }).result.operations;
  assert.equal(ops.length, 4);
  // Dara is immune: executor reports zero actual loss
  for (const o of ops) d.gm({ type: "recordDelivery", occurrenceId: curse.id, deliveryId: o.deliveryId, status: "applied", detail: { amount: o.pid === "dara" ? 0 : o.value } });
  assert.equal(d.do(USERS.gm2, { type: "confirmApplication", occurrenceId: curse.id }).result.operations.length, 0);
  // separate damage rolls when the author opts in
  const t2 = lab();
  t2.consequences.find(c => c.id === "curse").damage.shared = false;
  t2.consequences.find(c => c.id === "curse").timing = "immediate";
  t2.actions.find(a => a.id === "wall").outcomes.failure = { effects: [{ type: "consequence", ref: "curse" }] };
  const e = driver(t2);
  round1(e);
  e.check("bram", "wall", "ath", 3);
  const c2 = Object.values(e.run.occurrences)[0];
  e.ctx.queueDamage(2, 4, 6, 8);
  for (const p of ["elin", "corin", "bram", "dara"]) e.gm({ type: "submitSave", occurrenceId: c2.id, pid: p, nativeTotal: 1, source: "manual" });
  assert.deepEqual(Object.values(c2.deliveries).map(x => x.value), [2, 4, 6, 8]);
});

test("discovery and correction with co-owned PCs", () => {
  const t = lab();
  t.preparations[0].outcomes.success.effects.push({ type: "reveal", key: "text:clue", to: "self" }, { type: "reveal", key: "action:secret", to: "self" });
  const d = driver(t);
  d.gm({ type: "setParticipant", pid: "corin", owners: ["ann"] });
  d.gm({ type: "start" });
  const c = d.check("elin", "prep-train", "ath", 16);
  // perspective switch: same user, different PCs
  assert.equal(projectForPC(d.run, d.ctx, "elin").clues.length, 1);
  assert.equal(projectForPC(d.run, d.ctx, "corin").clues.length, 0);
  assert.ok(!dump(projectForPC(d.run, d.ctx, "corin")).includes("third barrel"));
  d.do(USERS.ann, { type: "share", pid: "elin", key: "text:clue", to: ["dara"] });
  assert.equal(d.view("dara").clues[0].from[0], "shared by Elin");
  assert.ok(!dump(d.view("bram")).includes("shared"), "the act of sharing stays inside its audience");
  // later correction: knowledge already seen is retained
  const corr = d.gm({ type: "gmCorrection", checkId: c.checkId, nativeTotal: 5, reason: "misread the die" }).result;
  assert.equal(corr.newTier, "failure");
  assert.ok(corr.reconcile.length > 0);
  assert.equal(d.view("elin").clues.length, 1);
  assert.equal(playerRecap(d.run, { pid: "dara" }).clues.length, 1);
  assert.equal(playerRecap(d.run, { pid: "bram" }).clues.length, 0);
});

test("threshold crossed then lost does not win; combat pauses without consuming rounds; carried vs expired dice", () => {
  const t = normalizeTemplate(structuredClone(FIND_ITEM));
  t.actions.push({ ...t.actions[0], id: "lead-hunch", name: "Follow a hunch", outcomes: { failure: { effects: [{ type: "track", track: "search", delta: -2 }] }, partial: { effects: [] }, success: { effects: [] } } });
  const d = driver(normalizeTemplate(t));
  d.gm({ type: "start" });
  for (const p of d.run.order) d.as(p, { type: "pass" });
  d.gm({ type: "beginRounds" });
  d.run.tracks.search = 8;
  d.check("elin", "lead-records", "inv", 16); // 10
  assert.equal(d.run.tracks.search, 10);
  d.check("corin", "lead-hunch", "inv", 2); // 8
  for (const p of ["bram", "dara"]) d.as(p, { type: "pass" });
  const c = d.close();
  assert.equal(c.close.nextRound, 2);
  assert.equal(d.run.status, "active");
  d.gm({ type: "combatStarted", combatId: "c1" });
  assert.equal(d.run.status, "paused");
  assert.equal(d.run.round, 2, "a combat turn does not consume a challenge round");
  d.gm({ type: "resume" });
  // carried vs expired dice against a delayed save after resolution
  const keep = d.gm({ type: "grantAward", award: { kind: "benefit", owner: "bram", count: 1, carryForward: true, eligible: { check: true, save: true } } }).result.awardId;
  const lose = d.gm({ type: "grantAward", award: { kind: "benefit", owner: "bram", count: 1 } }).result.awardId;
  d.gm({ type: "endEarly", endingId: "lost", fire: [] });
  assert.equal(d.run.awards.find(a => a.id === lose).status, "expired");
  assert.equal(d.run.awards.find(a => a.id === keep).status, "active");
});

test("group roll: 50% threshold, excusal, aid limits, retry delivery, party rest", () => {
  const d = driver(lab());
  round1(d);
  const g = d.gm({ type: "startGroup", actionId: "haul" }).result;
  assert.deepEqual(g.roster, ["elin", "corin", "bram", "dara"]);
  assert.equal(g.needed, 2, "four PCs at 50%: two qualifiers meet the threshold exactly");
  const ex = d.gm({ type: "excuseFromGroup", groupId: g.groupId, pid: "elin" }).result;
  assert.equal(ex.needed, 2, "with one excusal, two of three");
  const gb = d.as("bram", { type: "declareGroupRoll", groupId: g.groupId, approachId: "ath" }).result.checkId;
  const gc = d.as("corin", { type: "declareGroupRoll", groupId: g.groupId, approachId: "ath" }).result.checkId;
  const gd = d.as("dara", { type: "declareGroupRoll", groupId: g.groupId, approachId: "acr" }).result.checkId;
  // same-group Aid refused; the excused PC is outside the group and may help
  assert.equal(d.as("corin", { type: "offerAid", checkId: gb, approachId: "ath" }, { expectError: true }).error.code, "aid");
  assert.equal(d.as("elin", { type: "offerAid", checkId: gb, approachId: "inv" }).result.kind, "half");
  d.as("bram", { type: "roll", checkId: gb });
  d.ctx.queueD4(2);
  d.as("bram", { type: "submitResult", checkId: gb, nativeTotal: 11, source: "fixed", requestId: "gb-result" });
  assert.equal(d.run.checks[gb].result.total, 12);
  // retry delivery of the same participant result
  const rep = d.as("bram", { type: "submitResult", checkId: gb, nativeTotal: 11, source: "fixed", requestId: "gb-result" });
  assert.equal(rep.replay, true);
  d.as("dara", { type: "roll", checkId: gd });
  d.as("dara", { type: "submitResult", checkId: gd, nativeTotal: 5, source: "fixed" });
  d.as("corin", { type: "roll", checkId: gc });
  const out = d.as("corin", { type: "submitResult", checkId: gc, nativeTotal: 15, source: "fixed" }).result;
  assert.equal(out.tier, "success");
  assert.equal(out.qualifying, 2);
  assert.equal(out.needed, 2);
  assert.equal(d.run.actions.haul.resolved, true);
  assert.equal(Object.values(d.run.groups)[0].completed.length, 3, "each completed participant charged once");
  assert.equal(d.run.participants.elin.allow.main, true, "excused PC keeps their action");
  // zero participants never auto-succeed
  const e = driver(lab());
  round1(e);
  for (const p of e.run.order) e.gm({ type: "gmSetAllowance", pid: p, key: "main", value: false, reason: "test" });
  const g0 = e.gm({ type: "startGroup", actionId: "haul" }).result;
  assert.equal(e.run.groups[g0.groupId].status, "needs-gm");
  assert.equal(e.run.actions.haul.resolved, false);
  // party rest
  const p1 = d.gm({ type: "grantAward", award: { kind: "benefit", owner: "bram", count: 2 } }).result.awardId;
  const p2 = d.gm({ type: "grantAward", award: { kind: "benefit", owner: "party", count: 1 } }).result.awardId;
  const b1 = d.gm({ type: "grantAward", award: { kind: "bane", owner: "gm", count: 1 } }).result.awardId;
  // an individual sheet rest is not a party reset: nothing changes in the run
  assert.equal(d.run.awards.find(a => a.id === p1).status, "active");
  const prev = d.gm({ type: "partyRestPreview" }).result;
  assert.equal(prev.awards.length, 3);
  d.gm({ type: "partyRest" });
  for (const id of [p1, p2, b1]) assert.equal(d.run.awards.find(a => a.id === id).status, "expired");
  assert.equal(d.run.participants.elin.allow.main, true, "rest does not touch allowances");
});

test("late changes, hold, chat import, manual override, immune costs", () => {
  const d = driver();
  round1(d);
  // hidden DC edited before Roll: reconfirm without seeing the value
  const c = d.as("bram", { type: "declare", actionId: "grille", approachId: "athletics" }).result.checkId;
  d.gm({ type: "editRunAction", actionId: "grille", patch: { approaches: { athletics: { dcs: { success: 17 } } } } });
  const v = d.view("bram").checks.find(x => x.id === c);
  assert.equal(v.needsReconfirm, true);
  assert.ok(!/17/.test(v.notices.join(" ")));
  assert.equal(d.as("bram", { type: "roll", checkId: c }, { expectError: true }).error.code, "reconfirm");
  d.as("bram", { type: "reconfirm", checkId: c });
  d.as("bram", { type: "roll", checkId: c });
  // edit after Roll: committed rule preserved
  d.gm({ type: "editRunAction", actionId: "grille", patch: { approaches: { athletics: { dcs: { success: 13 } } } } });
  const late = d.as("corin", { type: "offerAid", checkId: c, approachId: "athletics" }, { expectError: true });
  assert.equal(late.error.code, "late");
  assert.equal(d.run.participants.corin.allow.aid, true, "late declaration is not charged");
  // attach an existing chat roll once; the committed DC (17) still applies
  const r = d.as("bram", { type: "submitResult", checkId: c, nativeTotal: 16, source: "chat", messageId: "msg1", resultKey: "msg1:0" });
  assert.equal(r.result.tier, "partial");
  // the same chat result cannot be reused for a second attempt
  const c2 = d.as("dara", { type: "declare", actionId: "gear", approachId: "perception" }).result.checkId;
  d.as("dara", { type: "roll", checkId: c2 });
  const dup = d.as("dara", { type: "submitResult", checkId: c2, nativeTotal: 16, source: "chat", messageId: "msg1", resultKey: "msg1:0" }, { expectError: true });
  assert.equal(dup.error.code, "reused");
  // physical dice only as a GM override
  const notGM = d.as("dara", { type: "submitResult", checkId: c2, nativeTotal: 18, source: "manual" }, { expectError: true });
  assert.equal(notGM.error.code, "permission");
  d.gm({ type: "submitResult", checkId: c2, nativeTotal: 18, source: "manual", reason: "physical dice" });
  assert.equal(d.run.checks[c2].result.source, "manual");
});

test("immune PC: mandatory ordinary penalty passes; offer requiring actual loss returns to the GM", () => {
  const t = lab();
  const d = driver(t);
  round1(d);
  d.check("bram", "door", "ath", 13); // partial: offered cost requiring actual loss
  const cost = Object.values(d.run.costs)[0];
  d.ctx.queueDamage(3);
  d.as("bram", { type: "decideCost", costId: cost.id, accept: true });
  const occ = d.run.occurrences[cost.occurrenceId];
  assert.equal(d.run.actions.door.resolved, false, "passage waits for an actual loss");
  const ops = d.gm({ type: "confirmApplication", occurrenceId: occ.id }).result.operations;
  d.gm({ type: "recordDelivery", occurrenceId: occ.id, deliveryId: ops[0].deliveryId, status: "applied", detail: { amount: 0 } });
  assert.equal(occ.status, "unmet");
  assert.ok(d.gmView().pendingGM.some(x => x.kind === "unmetLoss"));
  assert.equal(d.run.actions.door.resolved, false);
  assert.equal(d.gm({ type: "confirmApplication", occurrenceId: occ.id }, { expectError: true }).ok, false, "never charged again automatically");
  // ordinary mandatory penalty (watchtower grille): passage counts even when mitigated to zero
  const w = driver();
  round1(w);
  w.check("bram", "grille", "athletics", 13);
  assert.equal(w.run.actions.grille.resolved, true);
});

test("consequence repeat modes: once per challenge, once per round", () => {
  const t = lab();
  t.consequences.push({ id: "omen", name: "Omen", targets: "party", timing: "immediate", repeat: "once", narrative: "A raven watches." });
  t.consequences.push({ id: "drip", name: "Drip", targets: "lead", timing: "immediate", repeat: "perRound", narrative: "Water drips." });
  t.actions.find(a => a.id === "wall").outcomes.failure = { effects: [{ type: "consequence", ref: "omen" }, { type: "consequence", ref: "drip" }] };
  t.actions.find(a => a.id === "door").outcomes.failure = { effects: [{ type: "consequence", ref: "omen" }, { type: "consequence", ref: "drip" }] };
  const d = driver(normalizeTemplate(t));
  round1(d);
  d.check("bram", "wall", "ath", 1);
  d.check("dara", "door", "ath", 1);
  const count = id => Object.values(d.run.occurrences).filter(o => o.consequenceId === id).length;
  assert.equal(count("omen"), 1);
  assert.equal(count("drip"), 1, "once per round");
  for (const p of ["elin", "corin"]) d.gm({ type: "pass", pid: p });
  d.close();
  d.check("bram", "wall", "ath", 1);
  assert.equal(count("omen"), 1);
  assert.equal(count("drip"), 2, "a new round allows another");
});
