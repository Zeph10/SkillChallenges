// Per-character conditions, round-opening saves with chosen targets, GM switches, save-only bonus dice (1.1.0).
import test from "node:test";
import assert from "node:assert/strict";
import { driver } from "./harness.js";
import { parseEffects, parseCriteria } from "../skill-challenges/scripts/core/importer.js";
import { validateTemplate } from "../skill-challenges/scripts/core/validate.js";
import { projectForPC, projectForGM } from "../skill-challenges/scripts/core/projection.js";
import { normalizeTemplate } from "../skill-challenges/scripts/core/schema.js";

const sk = key => ({ id: key, kind: "skill", key });
const refs = t => ({ resolve(kind, text) {
  const list = { action: t.actions, consequence: t.consequences, track: t.tracks, state: t.states, trigger: t.triggers ?? [] }[kind] ?? [];
  const s = String(text).trim();
  const hit = list.filter(x => x.id === s || x.name?.toLowerCase() === s.toLowerCase());
  return hit.length === 1 ? { id: hit[0].id } : { error: `${kind} ${s}?` };
} });

function tpl() {
  const t = {
    id: "st", name: "States", rounds: { count: 3 },
    phases: { preparation: { enabled: false } },
    tracks: [{ id: "sec", name: "Security", start: 2, min: 0, max: 4 }],
    states: [
      { id: "frag", name: "Fragmentation", max: 3, visibility: "self", levels: [{ at: 1, text: "Disoriented" }, { at: 3, text: "Unmoored" }], bane: { at: 1, count: 1, tags: ["spatial"] } },
      { id: "iso", name: "Isolated", max: 1, visibility: "self" },
      { id: "hyp", name: "Hypnosis", max: 4, visibility: "gm", bane: { at: 2, count: 1, oncePerRound: true } },
      { id: "bearer", name: "Rod bearer", max: 1, visibility: "party" }
    ],
    actions: [
      { id: "walk", name: "Walk the hall", category: "obstacle", repeatable: true, tags: ["spatial"], approaches: [sk("ath")], dcs: { failure: 5, partial: 10, success: 15, exceptional: 20 } },
      { id: "talk", name: "Talk", category: "boon", repeatable: true, approaches: [sk("ath")], dcs: { failure: 5, partial: 10, success: 15, exceptional: 20 } },
      { id: "cut", name: "Cut off (isolated only)", category: "boon", approaches: [sk("ath")], dcs: { failure: 5, partial: 10, success: 15, exceptional: 20 } },
      { id: "steady", name: "Steady an ally", category: "boon", approaches: [sk("ath")], dcs: { failure: 5, partial: 10, success: 15, exceptional: 20 } },
      { id: "lever", name: "GM: the bearer is overwhelmed", category: "threat", hidden: true, lever: true, required: false, approaches: [sk("ath")] }
    ],
    consequences: [
      { id: "open", name: "Opening (WIS)", targets: "party", save: { ability: "wis", dc: 15 } },
      { id: "bolt", name: "Lightning (CON)", targets: "party", save: { ability: "con", dc: 15, onSuccess: "half" } }
    ],
    openings: [{ round: 1, consequence: "open" }, { rounds: [2], consequence: "bolt", targets: "chosen", count: 2, label: "Pick two, include the bearer" }],
    endings: [{ id: "win", name: "Everyone together", priority: 60, kind: "success" }, { id: "split", name: "Split up", priority: 50, kind: "neutral" }]
  };
  const R = refs(t);
  const fx = s => { const r = parseEffects(s, R); assert.deepEqual(r.errors, [], s); return r.effects; };
  t.actions[2].who = parseCriteria("PC Isolated >= 1", R);
  t.actions[0].outcomes = { failure: { effects: fx("Condition Fragmentation +1") } };
  t.actions[3].outcomes = { success: { effects: fx("Resolve; Benefit 1 to party for saves named \"Steadied\"") } };
  t.consequences[0].save.failEffects = fx("Condition Fragmentation +1");
  t.consequences[0].save.failBy = { margin: 5, effects: fx("Condition Isolated = 1") };
  t.consequences[1].save.failEffects = fx("Track Security -1 if PC Rod bearer >= 1");
  t.endings[0].when = parseCriteria("Final round AND No PC Isolated >= 1", R);
  t.endings[1].when = parseCriteria("Final round", R);
  return normalizeTemplate(t);
}

test("phrases: conditions, guards, save-only dice and condition criteria parse and validate", () => {
  const t = tpl();
  assert.equal(validateTemplate(t).errors.length, 0, JSON.stringify(validateTemplate(t).errors));
  const R = refs(t);
  assert.deepEqual(parseEffects("Condition Hypnosis = 0 to party", R).effects[0], { type: "state", state: "hyp", to: "party", set: 0 });
  assert.deepEqual(parseCriteria("Any PC Hypnosis >= 3", R), { anyState: "hyp", op: ">=", value: 3 });
  const b = parseEffects("Benefit 2 to party for saves", R).effects[0];
  assert.deepEqual(b.eligible, { check: false, save: true });
});

test("round 1 opening saves run in the module and failures raise conditions immediately", () => {
  const d = driver(tpl());
  d.gm({ type: "start" });
  const o = Object.values(d.run.occurrences).find(x => x.consequenceId === "open");
  assert.equal(o.status, "awaiting-saves");
  d.as("elin", { type: "submitSave", occurrenceId: o.id, pid: "elin", nativeTotal: 9 });   // fails by 6: Fragmentation +1 and Isolated
  d.as("corin", { type: "submitSave", occurrenceId: o.id, pid: "corin", nativeTotal: 13 }); // fails by 2: Fragmentation +1
  d.as("bram", { type: "submitSave", occurrenceId: o.id, pid: "bram", nativeTotal: 18 });
  assert.equal(d.run.states.elin.frag, 1); assert.equal(d.run.states.elin.iso, 1);
  assert.equal(d.run.states.corin.frag, 1); assert.equal(d.run.states.corin.iso, 0);
  assert.equal(d.run.states.bram.frag, 0);
  // undo restores the condition
  d.gm({ type: "undo" });
  assert.equal(d.run.states.bram.frag, 0);
});

test("who-gated actions, automatic condition Banes, once-per-round Banes", () => {
  const d = driver(tpl());
  d.gm({ type: "start" });
  d.gm({ type: "setState", pid: "elin", state: "frag", set: 1 });
  d.gm({ type: "setState", pid: "corin", state: "hyp", set: 2 });
  // Isolated-only action refused to a connected PC, allowed once isolated
  assert.throws(() => d.check("bram", "cut", "ath", 16));
  d.gm({ type: "setState", pid: "bram", state: "iso", set: 1 });
  assert.equal(d.check("bram", "cut", "ath", 16, { faces: {} }).tier, "success");
  // Fragmentation 1 adds a Bane only on spatial actions
  d.ctx.queueD4(3);
  const w = d.check("elin", "walk", "ath", 16);
  assert.equal(w.total, 13); assert.equal(w.tier, "partial");
  // Hypnosis 2: one Bane on the first check of the round only
  d.ctx.queueD4(2);
  assert.equal(d.check("corin", "talk", "ath", 16).total, 14);
});

test("chosen-target opening hazard, guarded effect on the bearer, save-only bonus dice", () => {
  const d = driver(tpl());
  d.gm({ type: "start" });
  const o1 = Object.values(d.run.occurrences).find(x => x.consequenceId === "open");
  for (const p of d.run.order) d.as(p, { type: "submitSave", occurrenceId: o1.id, pid: p, nativeTotal: 20 });
  d.gm({ type: "setState", pid: "bram", state: "bearer", set: 1 });
  d.check("elin", "steady", "ath", 16);
  const aw = d.run.awards.find(a => a.name === "Steadied");
  assert.deepEqual(aw.eligible, { check: false, save: true });
  for (const p of d.run.order) if (!["passed", "done"].includes(d.run.participants[p].readiness)) d.as(p, { type: "pass" });
  d.close();
  const o = Object.values(d.run.occurrences).find(x => x.consequenceId === "bolt");
  assert.equal(o.status, "awaiting-targets");
  assert.ok(projectForGM(d.run, d.ctx).pendingGM.some(q => q.kind === "targets"));
  d.gm({ type: "chooseTargets", occurrenceId: o.id, pids: ["bram", "dara"] });
  assert.equal(o.status, "awaiting-saves");
  // the Steadied die is offered on Dara's save, never on a check
  const pv = projectForPC(d.run, d.ctx, "dara");
  assert.equal(pv.saves[0].bonuses[0].name, "Steadied");
  d.as("dara", { type: "requestBenefit", pid: "dara", checkId: o.saves.dara.checkId, awardId: aw.id, count: 1 });
  d.ctx.queueD4(4);
  d.as("dara", { type: "submitSave", occurrenceId: o.id, pid: "dara", nativeTotal: 12 }); // 12 + 4 = 16 saves
  assert.equal(o.saves.dara.success, true);
  d.as("bram", { type: "submitSave", occurrenceId: o.id, pid: "bram", nativeTotal: 5 });  // bearer fails: Security -1
  assert.equal(d.run.tracks.sec, 1);
});

test("GM switches turn on and off; endings read conditions; players see only their own", () => {
  const d = driver(tpl());
  d.gm({ type: "start" });
  d.gm({ type: "settleNarratively", actionId: "lever", reason: "switch" });
  assert.equal(d.run.actions.lever.resolved, true);
  d.gm({ type: "unsettleAction", actionId: "lever" });
  assert.equal(d.run.actions.lever.resolved, false);
  d.gm({ type: "setState", pid: "elin", state: "iso", set: 1 });
  d.gm({ type: "setState", pid: "corin", state: "hyp", set: 3 });
  const pv = projectForPC(d.run, d.ctx, "elin");
  assert.ok(pv.conditions.some(c => c.mine && c.state === "iso" && c.value === 1));
  assert.ok(!pv.conditions.some(c => c.state === "hyp"));          // GM-only condition hidden
  assert.ok(!pv.conditions.some(c => !c.mine && c.state === "iso")); // others' self-only conditions hidden
  const o1 = Object.values(d.run.occurrences).find(x => x.consequenceId === "open");
  for (const p of d.run.order) d.as(p, { type: "submitSave", occurrenceId: o1.id, pid: p, nativeTotal: 20 });
  for (let r = 0; r < 3; r++) {
    for (const p of d.run.order) if (!["passed", "done"].includes(d.run.participants[p].readiness)) d.as(p, { type: "pass" });
    const o = Object.values(d.run.occurrences).find(x => x.status === "awaiting-targets");
    if (o) d.gm({ type: "chooseTargets", occurrenceId: o.id, pids: ["dara"] });
    const s = Object.values(d.run.occurrences).find(x => x.status === "awaiting-saves");
    if (s) d.as("dara", { type: "submitSave", occurrenceId: s.id, pid: "dara", nativeTotal: 20 });
    if (d.run.status !== "active") break;
    d.close();
  }
  assert.equal(d.run.ending?.id, "split");
});
