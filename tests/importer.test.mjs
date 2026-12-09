import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import XLSX from "xlsx";
import { workbookToSheets, sheetsToWorkbook } from "../skill-challenges/scripts/core/xlsx-adapter.js";
import { importWorkbook, exportWorkbookRows, diffTemplates, mergeTemplates, SHEETS, ACTION_COLUMNS } from "../skill-challenges/scripts/core/importer.js";
import { playableDefinition } from "../skill-challenges/scripts/core/editor.js";
import { normalizeTemplate } from "../skill-challenges/scripts/core/schema.js";
import { WATCHTOWER } from "../skill-challenges/scripts/core/examples/watchtower.js";
import { PURSUIT, INFILTRATION } from "../skill-challenges/scripts/core/examples/structures.js";
import { exportTemplate, importTemplateJSON } from "../skill-challenges/scripts/core/persistence.js";
import { SIX_ACTION_ROWS, sixActionViaEditor } from "./fixtures/six-action.js";

const read = f => workbookToSheets(XLSX, fs.readFileSync(new URL(`../skill-challenges/spreadsheets/${f}`, import.meta.url)));
const semantic = t => {
  const n = normalizeTemplate(structuredClone(t));
  return {
    play: playableDefinition(n),
    unresolved: [...n.preparations, ...n.actions].map(a => [a.id, a.unresolved, a.when]),
    consequences: n.consequences.map(c => ({ ...c, damage: c.damage ? { ...c.damage, shared: c.damage.shared !== false } : null })),
    endings: n.endings, fallbacks: n.fallbacks, flags: n.flags, resources: n.resources, phases: n.phases, visibility: n.defaults.visibility, texts: n.texts, tracks: n.tracks, triggers: n.triggers
  };
};

test("the filled workbook imports to the same playable definition as the shipped demo", () => {
  const res = importWorkbook(read("flooded-watchtower.xlsx"), { participants: 4 });
  assert.deepEqual(res.errors, []);
  assert.deepEqual(semantic(res.template), semantic(WATCHTOWER));
});

test("blank workbook imports with a clear error, not a crash", () => {
  const res = importWorkbook(read("skill-challenges-blank.xlsx"));
  assert.equal(res.ok, false);
  assert.ok(res.errors.some(e => e.sheet === "Challenge" && e.field === "Name"));
  assert.ok(res.errors.some(e => e.sheet === "Actions"));
});

test("six actions, two exceptional outcomes: workbook route equals editor route", () => {
  const wb = importWorkbook(read("six-action-example.xlsx"));
  assert.deepEqual(wb.errors, []);
  const ed = sixActionViaEditor();
  assert.deepEqual(playableDefinition(wb.template), playableDefinition(ed));
  const ex = wb.template.actions.filter(a => a.tiers.exceptional?.enabled);
  assert.equal(ex.length, 2);
  assert.equal(wb.template.actions.length, 6);
  // the same rows parsed without the xlsx layer give the same result
  assert.deepEqual(playableDefinition(importWorkbook(SIX_ACTION_ROWS).template), playableDefinition(ed));
});

test("errors are reported by sheet, row and field, and the whole import is rejected", () => {
  const rows = structuredClone(SIX_ACTION_ROWS);
  rows.Actions[1].Type = "Hazard";
  rows.Actions[2]["Approach 1"] = "Basket Weaving";
  rows.Actions[3]["Success DC"] = 10; // below the inherited partial 12
  rows.Effects = [{ Action: "Nonexistent", Tier: "Success", Effects: "Resolve" }, { Action: "Climb the crates", Tier: "Sideways", Effects: "Resolve" }];
  const res = importWorkbook(rows);
  assert.equal(res.ok, false);
  const msg = res.errors.map(e => `${e.sheet}:${e.row}:${e.field}`);
  assert.ok(msg.includes("Actions:3:Type"), msg.join(" | "));
  assert.ok(msg.includes("Actions:4:Approach 1"));
  assert.ok(msg.includes("Effects:2:Action"));
  assert.ok(msg.includes("Effects:3:Tier"));
  // broken threshold band surfaces from validation with the action's row
  const rows2 = structuredClone(SIX_ACTION_ROWS);
  rows2.Actions[3]["Success DC"] = 10;
  const r2 = importWorkbook(rows2);
  assert.ok(r2.errors.some(e => e.sheet === "Actions" && e.row === 5 && /must be higher/.test(e.message)));
  // duplicate IDs and ambiguous references
  const rows3 = structuredClone(SIX_ACTION_ROWS);
  rows3.Actions[0].ID = "same"; rows3.Actions[1].ID = "same";
  assert.ok(importWorkbook(rows3).errors.some(e => /Duplicate ID/.test(e.message)));
  const rows4 = structuredClone(SIX_ACTION_ROWS);
  rows4.Actions[1].Name = rows4.Actions[0].Name;
  rows4.Effects = [{ Action: rows4.Actions[0].Name, Tier: "Success", Effects: "Resolve" }];
  assert.ok(importWorkbook(rows4).errors.some(e => /more than one/.test(e.message)));
});

test("cells are data: formulas and script-like text are never evaluated", () => {
  const rows = structuredClone(SIX_ACTION_ROWS);
  rows.Actions[0].Description = "=HYPERLINK(\"http://x\")";
  rows.Actions[0].Success = "<script>alert(1)</script>";
  const res = importWorkbook(rows);
  assert.equal(res.ok, true);
  assert.equal(res.template.actions[0].description, "=HYPERLINK(\"http://x\")");
});

test("reimport: renames keep IDs, reordered rows are fine, ambiguous rows ask the GM, dangling merge refused", () => {
  const first = importWorkbook(SIX_ACTION_ROWS).template;
  // export (fills IDs), rename one, reorder, drop one, add one
  const rows = exportWorkbookRows(first);
  rows.Actions.reverse();
  rows.Actions.find(r => r.ID === "climb-the-crates").Name = "Scale the crate stack";
  rows.Actions = rows.Actions.filter(r => r.ID !== "distract-the-patrol");
  rows.Actions.push({ ...rows.Actions[0], ID: "", Name: "Bribe the patrol", Type: "Threat" });
  const second = importWorkbook(rows, { base: first }).template;
  const d = diffTemplates(first, second);
  assert.deepEqual(d.renamed, [{ id: "climb-the-crates", from: "Climb the crates", to: "Scale the crate stack" }]);
  assert.deepEqual(d.removed.map(x => x.id), ["distract-the-patrol"]);
  assert.deepEqual(d.added.map(x => x.name), ["Bribe the patrol"]);
  assert.equal(d.ambiguous.length, 1, "removed threat and added threat: GM chooses whether they are the same row");
  const m = mergeTemplates(first, second, { matches: { [d.added[0].id]: "distract-the-patrol" } });
  assert.equal(m.ok, true);
  assert.ok(m.template.actions.some(a => a.id === "distract-the-patrol" && a.name === "Bribe the patrol"));
  // dangling: a kept action points at a removed one
  const t3 = structuredClone(first);
  t3.actions[0].outcomes.success.effects = [{ type: "resolve", target: "distract-the-patrol" }];
  const m2 = mergeTemplates(t3, second, { accept: ["distract-the-patrol"] });
  assert.equal(m2.ok, false);
  assert.ok(m2.errors.some(e => /Unknown action "distract-the-patrol"/.test(e.message)));
});

test("JSON round trip preserves custom structures, deferred effects, IDs and reveal settings", () => {
  for (const t of [WATCHTOWER, PURSUIT, INFILTRATION]) {
    const n = normalizeTemplate(structuredClone(t));
    const out = JSON.stringify(exportTemplate(n));
    const back = importTemplateJSON(out);
    assert.equal(back.ok, true, JSON.stringify(back.errors));
    assert.deepEqual(back.template, n);
  }
  // a colliding unrelated template is reported for copy/replace
  const other = { ...normalizeTemplate(structuredClone(PURSUIT)), id: "flooded-watchtower" };
  const res = importTemplateJSON(JSON.stringify(exportTemplate(other)), { existing: [normalizeTemplate(structuredClone(WATCHTOWER))] });
  assert.equal(res.collision.id, "flooded-watchtower");
  assert.equal(res.collision.sameTemplate, false);
});

test("export -> xlsx -> import parity for structures", () => {
  for (const t of [PURSUIT, INFILTRATION]) {
    const rows = exportWorkbookRows(t);
    const wb = sheetsToWorkbook(XLSX, rows, { [SHEETS.actions]: ACTION_COLUMNS });
    const buf = XLSX.write(wb, { type: "buffer", bookType: "xlsx" });
    const res = importWorkbook(workbookToSheets(XLSX, buf));
    assert.deepEqual(res.errors, [], t.name);
    assert.deepEqual(semantic(res.template), semantic(t));
  }
});

test("editor carry-over keeps advanced fields and rename updates phrase cells", async () => {
  const { carryAdvanced, renameInRows } = await import("../skill-challenges/scripts/core/editor.js");
  const base = normalizeTemplate(structuredClone(WATCHTOWER));
  base.consequences.find(c => c.id === "courtyard-scouts").enemies.actorUuid = "Actor.scout123";
  base.actions.find(a => a.id === "grille").visibility = { tierName: "hidden" };
  const rows = exportWorkbookRows(base);
  renameInRows(rows, "Douse the beacon", "Smother the beacon");
  rows.Actions.find(r => r.ID === "beacon").Name = "Smother the beacon";
  const res = importWorkbook(rows, { base });
  assert.deepEqual(res.errors, []);
  const out = carryAdvanced(base, res.template);
  assert.equal(out.consequences.find(c => c.id === "courtyard-scouts").enemies.actorUuid, "Actor.scout123");
  assert.equal(out.actions.find(a => a.id === "grille").visibility.tierName, "hidden");
  assert.equal(out.actions.find(a => a.id === "beacon").name, "Smother the beacon");
  // the fallback that resolves the beacon still points at it
  assert.ok(out.fallbacks.find(f => f.id === "culvert-douse").effects.some(e => e.target === "beacon"));
});
