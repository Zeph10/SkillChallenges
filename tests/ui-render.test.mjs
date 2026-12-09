/**
 * Renders every interface against real engine projections with minimal Foundry stubs. This is NOT a Foundry test:
 * it proves the UI code runs, renders every state reached by the walkthrough, and that player HTML contains no
 * hidden data. In-world behaviour still needs the checklist in VERIFY.md.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

await import("./foundry-stubs.js");
const { driver } = await import("./harness.js");
const { client } = await import("../skill-challenges/scripts/foundry/client.js");
const { PlayerBoard } = await import("../skill-challenges/scripts/apps/player-board.js");
const { GMBoard } = await import("../skill-challenges/scripts/apps/gm-board.js");
const { EditorApp } = await import("../skill-challenges/scripts/apps/editor.js");
const { LibraryApp } = await import("../skill-challenges/scripts/apps/library.js");
const { PendingApp } = await import("../skill-challenges/scripts/apps/pending.js");
const { projectForPC, projectForGM } = await import("../skill-challenges/scripts/core/projection.js");
const { labels } = await import("../skill-challenges/scripts/foundry/adapter.js");
const { normalizeTemplate } = await import("../skill-challenges/scripts/core/schema.js");
const { WATCHTOWER } = await import("../skill-challenges/scripts/core/examples/watchtower.js");

function publish(d) {
  const L = labels();
  const gm = projectForGM(d.run, d.ctx, { labels: L });
  client.views.set(d.run.id, { kind: "gm", runId: d.run.id, gm, pcs: Object.fromEntries(d.run.order.map(p => [p, projectForPC(d.run, d.ctx, p, { labels: L })])) });
}

function renderAll(d, label) {
  publish(d);
  const gmHtml = new GMBoard(d.run.id).body();
  assert.ok(gmHtml.length > 500, `${label}: GM board rendered`);
  for (const pid of d.run.order) {
    const pb = new PlayerBoard({ runId: d.run.id, pid });
    const html = pb.body();
    assert.ok(html.includes(d.run.name), `${label}: ${pid} board rendered`);
    assert.ok(!/Scouts alerted|courtyard|two scouts/i.test(html), `${label}: no scouts on ${pid}'s board`);
    // the generic proposal list names every tool equally; what must never appear is the grille's hidden route
    assert.ok(!html.includes('value="thieves-tools"') || d.run.knowledge[pid]?.["approach:grille:thieves-tools"], `${label}: hidden approach not offered to ${pid}`);
  }
  return gmHtml;
}

test("every board renders through the whole watchtower walkthrough without leaking", () => {
  const d = driver();
  renderAll(d, "prepared");
  d.gm({ type: "start" });
  renderAll(d, "preparation");
  d.ctx.queueD4(2);
  const prep = d.as("elin", { type: "declare", actionId: "prep-tide", approachId: "investigation" });
  d.as("corin", { type: "offerAid", checkId: prep.result.checkId, approachId: "investigation" });
  renderAll(d, "declared with aid");
  d.as("elin", { type: "roll", checkId: prep.result.checkId });
  d.as("elin", { type: "submitResult", checkId: prep.result.checkId, nativeTotal: 13, source: "fixed" });
  for (const p of ["corin", "bram", "dara"]) d.as(p, { type: "pass" });
  d.gm({ type: "beginRounds" });
  renderAll(d, "round one");
  d.as("bram", { type: "declare", actionId: "grille", approachId: "athletics" });
  d.as("corin", { type: "declare", actionId: "grille", approachId: "athletics" });
  const gm = renderAll(d, "contested");
  assert.match(gm, /SKILLCHALLENGES.GM.Contest/);
  d.as("dara", { type: "propose", kind: "approach", actionId: "grille", approach: { kind: "tool", key: "thief" }, text: "Pick it" });
  const gm2 = renderAll(d, "proposal");
  assert.match(gm2, /matches hidden approach|MatchesHidden/);
  d.gm({ type: "resolveContest", checkId: Object.values(d.run.checks).find(c => c.pid === "bram" && c.actionId === "grille").id });
  d.ctx.queueD4(3);
  const c = Object.values(d.run.checks).find(x => x.pid === "bram" && x.status === "declared");
  d.as("corin", { type: "offerAid", checkId: c.id, approachId: "athletics" });
  d.as("bram", { type: "roll", checkId: c.id });
  d.as("bram", { type: "submitResult", checkId: c.id, nativeTotal: 11, source: "fixed" });
  renderAll(d, "save pending");
  const occ = Object.values(d.run.occurrences)[0];
  d.ctx.queueDamage(4);
  d.as("bram", { type: "submitSave", occurrenceId: occ.id, nativeTotal: 9, source: "fixed" });
  renderAll(d, "awaiting confirmation");
  for (const p of ["elin", "corin", "dara"]) d.as(p, { type: "pass" });
  const pv = d.gm({ type: "previewRoundClose" }).result;
  d.gm({ type: "closeRound", previewSeq: pv.previewSeq });
  renderAll(d, "round two");
  for (const p of d.run.order) d.as(p, { type: "pass" });
  d.ctx.queueDamage(3, 2);
  d.close();
  for (const p of d.run.order) d.as(p, { type: "pass" });
  d.close();
  const gmEnd = renderAll(d, "resolved");
  assert.match(gmEnd, /Overland escape/);
});

test("editor renders every tab and library and pending render", () => {
  const ed = new EditorApp(normalizeTemplate(structuredClone(WATCHTOWER)));
  for (const tab of ["general", "actions", "consequences", "structure", "advanced", "check"]) {
    ed.tab = tab;
    ed.open.add("grille");
    const html = ed.body();
    assert.ok(html.length > 200, tab);
  }
  assert.equal(ed.result.errors.length, 0);
  client.library = [normalizeTemplate(structuredClone(WATCHTOWER))];
  const lib = new LibraryApp();
  lib.runs = [{ id: "r1", name: "Run", status: "active", round: 1, phase: "actions" }];
  assert.match(lib.body(), /The Flooded Watchtower/);
  const pend = new PendingApp();
  pend.items = [];
  assert.ok(pend.body().length > 50);
});

test("no app uses an action name Foundry's ApplicationV2 handles itself", async () => {
  const fs = await import("node:fs");
  const dir = new URL("../skill-challenges/scripts/apps/", import.meta.url);
  for (const f of fs.readdirSync(dir)) {
    const src = fs.readFileSync(new URL(f, dir), "utf8");
    for (const reserved of ["close", "tab", "toggleControls"]) {
      assert.ok(!src.includes(`data-action="${reserved}"`) && !src.includes(`btn("${reserved}"`), `${f} uses the reserved action "${reserved}"`);
    }
  }
});
