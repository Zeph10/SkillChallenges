/**
 * Build the downloadable workbooks with dropdowns (exceljs, build-time only):
 *   spreadsheets/skill-challenges-blank.xlsx
 *   spreadsheets/flooded-watchtower.xlsx     (filled example, generated from the shipped demo template)
 *   spreadsheets/six-action-example.xlsx     (ordinary prep: six actions, two exceptional outcomes)
 */
import ExcelJS from "exceljs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  SHEETS, ACTION_COLUMNS, APPROACH_DETAIL_COLUMNS, EFFECT_COLUMNS, CONSEQUENCE_COLUMNS, TRACK_COLUMNS, TRIGGER_COLUMNS,
  ENDING_COLUMNS, EXTRA_COLUMNS, FALLBACK_COLUMNS, CLUE_COLUMNS, CHALLENGE_FIELDS, ENUMS, exportWorkbookRows, APPROACH_SLOTS
} from "../skill-challenges/scripts/core/importer.js";
import { SKILLS, TOOLS, ABILITY_LABELS, ABILITY_SHORT } from "../skill-challenges/scripts/core/labels.js";
import { WATCHTOWER } from "../skill-challenges/scripts/core/examples/watchtower.js";
import { SIX_ACTION_ROWS } from "../tests/fixtures/six-action.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.resolve(here, "../skill-challenges/spreadsheets");

const COLUMNS = {
  [SHEETS.actions]: ACTION_COLUMNS,
  [SHEETS.approaches]: APPROACH_DETAIL_COLUMNS,
  [SHEETS.effects]: EFFECT_COLUMNS,
  [SHEETS.consequences]: CONSEQUENCE_COLUMNS,
  [SHEETS.tracks]: TRACK_COLUMNS,
  [SHEETS.triggers]: TRIGGER_COLUMNS,
  [SHEETS.endings]: ENDING_COLUMNS,
  [SHEETS.extras]: EXTRA_COLUMNS,
  [SHEETS.fallbacks]: FALLBACK_COLUMNS,
  [SHEETS.clues]: CLUE_COLUMNS
};

const LISTS = {
  Type: ENUMS.Type,
  YesNo: ENUMS.YesNo,
  Approach: [...Object.values(SKILLS), ...Object.values(TOOLS), ...Object.values(ABILITY_LABELS)],
  Tier: ENUMS.Tier,
  Targets: ENUMS.Targets,
  Timing: ENUMS.Timing,
  OnSave: ENUMS.OnSave,
  Visibility: ENUMS.Visibility,
  Repeat: ENUMS.Repeat,
  ConsRepeat: ENUMS.ConsRepeat,
  Kind: ENUMS.Kind,
  Ability: Object.values(ABILITY_SHORT),
  RollVisibility: ENUMS.RollVisibility,
  DCVisibility: ENUMS.DCVisibility,
  Tiers: ENUMS.Tiers,
  Combat: ENUMS.Combat,
  Field: CHALLENGE_FIELDS
};

/** Which list each column draws its dropdown from. */
const DROPDOWNS = {
  [SHEETS.actions]: {
    Type: "Type", Required: "YesNo", Passable: "YesNo", Hidden: "YesNo", Persistent: "YesNo", "Roll visibility": "RollVisibility",
    ...Object.fromEntries(Array.from({ length: APPROACH_SLOTS }, (_, i) => [[`Approach ${i + 1}`, "Approach"], [`Hidden ${i + 1}`, "YesNo"]]).flat())
  },
  [SHEETS.approaches]: { Approach: "Approach", Hidden: "YesNo", "Requires proficiency": "YesNo" },
  [SHEETS.effects]: { Tier: "Tier", Visibility: "Visibility" },
  [SHEETS.consequences]: { Targets: "Targets", Timing: "Timing", Save: "Ability", "On save": "OnSave", "Shared roll": "YesNo", Visibility: "Visibility", Repeat: "ConsRepeat", "Requires actual loss": "YesNo" },
  [SHEETS.tracks]: { Visible: "YesNo" },
  [SHEETS.triggers]: { Repeat: "Repeat", Visibility: "Visibility" },
  [SHEETS.endings]: { Kind: "Kind", Retreat: "YesNo" },
  [SHEETS.extras]: { Visibility: "Visibility" },
  [SHEETS.clues]: { Visibility: "Visibility" }
};

const CHALLENGE_DROPDOWNS = {
  Tiers: "Tiers", "DC visibility": "DCVisibility", "Tier names visible": "YesNo", "Roll visibility": "RollVisibility",
  "Post-roll hold": "YesNo", "Requires proficiency": "YesNo", Preparation: "YesNo", Combat: "Combat"
};

const HINTS = {
  [SHEETS.actions]: "One row per action. Blank DC cells inherit (approach → action → challenge). IDs are generated; leave ID blank.",
  [SHEETS.approaches]: "Optional: a fifth approach, or exceptions such as an approach-only Exceptional DC.",
  [SHEETS.effects]: "Optional: effects for one action tier. A row replaces that tier's default effects (Resolve on partial/success).",
  [SHEETS.consequences]: "Optional: saves, damage, conditions and enemies. Refer to them from Effects by name.",
  [SHEETS.tracks]: "Optional: numeric tracks (progress, alarm, distance).",
  [SHEETS.triggers]: "Optional: round-close events. Add a Limit for any repeat.",
  [SHEETS.endings]: "Highest priority wins when several match at a round close; ties go to the GM.",
  [SHEETS.extras]: "Optional: extra ending lines that only appear when their condition holds.",
  [SHEETS.fallbacks]: "Optional: what the GM can offer when an impassable obstacle blocks the round.",
  [SHEETS.clues]: "Optional: clues revealed by effects (Reveal clue <title>)."
};

const INSTRUCTIONS = [
  ["Skill Challenges workbook", ""],
  ["", ""],
  ["How to use", "Fill in Challenge and Actions. Everything else is optional. Import from the Skill Challenges library in Foundry (Import → Spreadsheet). The importer previews changes and lists any error by sheet, row and field."],
  ["IDs", "Leave ID cells blank. The importer generates stable IDs and keeps them when you reimport. Exports fill them in; keep them if you rename things."],
  ["Inheritance", "A blank DC means inherit: approach DC → action DC → challenge DC. Type 0 if you really mean zero. A blank outcome text uses the default line for that action type; type a single - for no text."],
  ["Tiers", "Inclusive lower bounds. With 3 tiers: below Partial DC fails, Partial DC and up is partial, Success DC and up succeeds. Fill Exceptional DC on an action row to give that action an exceptional outcome."],
  ["Approaches", "Pick a skill, tool or ability from the dropdown. Abilities: STR/CON style list; blank means the normal ability. Hidden = Yes keeps the approach secret until revealed."],
  ["Rounds", "all, a single round (2), a list (1,3) or a range (1-2)."],
  ["", ""],
  ["Example action row", "Name: Force the iron grille | Type: Obstacle | Rounds: 1 | Deadline: 1 | Required: Yes | Passable: No | Approach 1: Athletics | Abilities 1: STR/CON | Partial DC 1: 12 | Success DC 1: 16"],
  ["Example action row", "Name: Pick the lock | Type: Obstacle | Approach 1: Thieves' Tools | Hidden 1: Yes | Success DC 1: 14 | Success: The lock clicks open."],
  ["Example action row", "Name: Read the old map | Type: Boon | Approach 1: Investigation | Exceptional DC: 20 | Exceptional: You also spot the hidden stair."],
  ["", ""],
  ["Effect phrases", "Separate with ;  Examples: Resolve | Resolve Force the iron grille | Flag lookoutRescued | Flag beaconLit = false | Track Search +2 | Item Dry climbing gear to party | Lose item Dry climbing gear | Benefit 1 to party | Advantage to party on Raise the signal flag | Bane 1 gm | Reveal DC Force the iron grille / Athletics / Success to self | Reveal approach Force the iron grille / Thieves' Tools to self | Consequence Icy surge | Cost Icy surge => Resolve | Cost resource supply -1 party => Resolve, Flag beaconLit = false | Expire | Unlock <action> | Text: some words"],
  ["Condition phrases", "Final round | Always | All required resolved | Round 2 | Flag lookoutRescued | Not flag beaconLit | Track Distance >= 6 | Action Douse the beacon unresolved | Item Dry climbing gear. Join with AND or with OR (not both)."],
  ["Visibility", "Public: everyone. Private: only the affected PCs. GM only: hidden until revealed. Hidden consequences never appear in player views or recaps."],
  ["Safety", "Cells are read as data only; nothing in this workbook is executed."]
];

function addListsSheet(wb) {
  const ws = wb.addWorksheet("Lists", { state: "veryHidden" });
  const names = Object.keys(LISTS);
  names.forEach((name, c) => {
    ws.getCell(1, c + 1).value = name;
    LISTS[name].forEach((v, r) => { ws.getCell(r + 2, c + 1).value = v; });
  });
  const ranges = {};
  names.forEach((name, c) => {
    const col = ws.getColumn(c + 1).letter;
    ranges[name] = `Lists!$${col}$2:$${col}$${LISTS[name].length + 1}`;
  });
  return ranges;
}

function styleHeader(ws) {
  const row = ws.getRow(1);
  row.font = { bold: true, color: { argb: "FFFFFFFF" } };
  row.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF3D4A5C" } };
  row.alignment = { vertical: "middle", wrapText: true };
  row.height = 30;
  ws.views = [{ state: "frozen", ySplit: 1, xSplit: 0 }];
}

function addDataSheet(wb, name, columns, rows, ranges) {
  const ws = wb.addWorksheet(name);
  ws.columns = columns.map(c => ({ header: c, key: c, width: Math.min(48, Math.max(12, c.length + 4, /text|Description|Effects|When|Success|Failure|Partial|Exceptional|Unresolved/.test(c) ? 36 : 0)) }));
  for (const r of rows) ws.addRow(Object.fromEntries(columns.map(c => [c, r[c] === undefined || r[c] === null ? "" : r[c]])));
  styleHeader(ws);
  const dd = DROPDOWNS[name] ?? {};
  columns.forEach((c, i) => {
    const list = dd[c];
    if (!list) return;
    const letter = ws.getColumn(i + 1).letter;
    ws.dataValidations.add(`${letter}2:${letter}500`, {
      type: "list", allowBlank: true, formulae: [ranges[list]], showErrorMessage: true,
      errorStyle: "error", errorTitle: "Choose from the list", error: `Pick a value for ${c} from the dropdown.`
    });
  });
  ws.getCell(1, 1).note = HINTS[name] ?? "";
  return ws;
}

function addChallengeSheet(wb, rows, ranges) {
  const ws = wb.addWorksheet(SHEETS.challenge);
  ws.columns = [{ header: "Field", key: "Field", width: 24 }, { header: "Value", key: "Value", width: 80 }];
  for (const r of rows) ws.addRow(r);
  styleHeader(ws);
  ws.eachRow((row, n) => {
    if (n === 1) return;
    const f = row.getCell(1).value;
    const list = CHALLENGE_DROPDOWNS[f];
    if (list) row.getCell(2).dataValidation = { type: "list", allowBlank: true, formulae: [ranges[list]], showErrorMessage: true, error: `Pick a value for ${f}.` };
    row.getCell(2).alignment = { wrapText: true, vertical: "top" };
  });
  ws.getCell(1, 1).note = "Challenge-wide settings. Blank values use the defaults.";
}

function addInstructions(wb) {
  const ws = wb.addWorksheet("Instructions");
  ws.columns = [{ header: "Topic", key: "a", width: 24 }, { header: "Notes", key: "b", width: 140 }];
  for (const [a, b] of INSTRUCTIONS) ws.addRow({ a, b });
  styleHeader(ws);
  ws.eachRow(r => { r.alignment = { wrapText: true, vertical: "top" }; });
}

async function build(file, sheets) {
  const wb = new ExcelJS.Workbook();
  wb.creator = "Skill Challenges";
  wb.created = new Date(0);
  addInstructions(wb);
  const ranges = addListsSheet(wb);
  addChallengeSheet(wb, sheets[SHEETS.challenge], ranges);
  for (const [name, cols] of Object.entries(COLUMNS)) addDataSheet(wb, name, cols, sheets[name] ?? [], ranges);
  // keep the Lists sheet last and the instructions first
  await wb.xlsx.writeFile(path.join(OUT, file));
  console.log("wrote", file);
}

const blankChallenge = CHALLENGE_FIELDS.map(Field => ({
  Field,
  Value: { Rounds: 3, Tiers: "3", "Partial DC": 12, "Success DC": 15, "DC visibility": "Hidden", "Tier names visible": "Yes", "Roll visibility": "Public", Preparation: "Yes", "Starting supply": 0, Structure: "custom", Combat: "Pause", "Post-roll hold": "No", "Requires proficiency": "No" }[Field] ?? ""
}));

await build("skill-challenges-blank.xlsx", { [SHEETS.challenge]: blankChallenge });
await build("flooded-watchtower.xlsx", exportWorkbookRows(WATCHTOWER));
await build("six-action-example.xlsx", SIX_ACTION_ROWS);
