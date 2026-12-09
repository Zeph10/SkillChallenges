/**
 * Template editor. It edits the same rows as the spreadsheet (one card per action, inherited defaults shown as
 * placeholders, duplicate-row and inline "Add exception"), and builds the template with the same importer, so
 * both authoring routes produce identical definitions. Validation runs on every change.
 */
import { ScApp, h, btn, badge, opt, confirmBox, showHTML } from "./base.js";
import { t } from "../foundry/constants.js";
import { client } from "../foundry/client.js";
import { labels } from "../foundry/adapter.js";
import { importWorkbook, exportWorkbookRows, ENUMS, SHEETS, APPROACH_SLOTS, CONSEQUENCE_COLUMNS, TRACK_COLUMNS, TRIGGER_COLUMNS, ENDING_COLUMNS, EXTRA_COLUMNS, FALLBACK_COLUMNS, CLUE_COLUMNS, ACTION_COLUMNS } from "../core/importer.js";
import { carryAdvanced, renameInRows, findReferences, dicePreview } from "../core/editor.js";
import { previewBands } from "../core/tiers.js";
import { allActions, normalizeTemplate } from "../core/schema.js";
import { errorTable } from "./library.js";
import { clone } from "../core/util.js";

const TABS = ["general", "actions", "consequences", "structure", "advanced", "check"];
const CHALLENGE_ENUM = { Tiers: ENUMS.Tiers, "DC visibility": ENUMS.DCVisibility, "Tier names visible": ENUMS.YesNo, "Roll visibility": ENUMS.RollVisibility, "Post-roll hold": ENUMS.YesNo, "Requires proficiency": ENUMS.YesNo, Preparation: ENUMS.YesNo, Combat: ENUMS.Combat };
const COL_ENUM = {
  Type: ENUMS.Type, Required: ENUMS.YesNo, Passable: ENUMS.YesNo, Hidden: ENUMS.YesNo, Persistent: ENUMS.YesNo, "Roll visibility": ENUMS.RollVisibility,
  Targets: ENUMS.Targets, Timing: ENUMS.Timing, "On save": ENUMS.OnSave, Visibility: ENUMS.Visibility, Repeat: ENUMS.ConsRepeat, Kind: ENUMS.Kind, Retreat: ENUMS.YesNo,
  Visible: ENUMS.YesNo, "Shared roll": ENUMS.YesNo, "Requires actual loss": ENUMS.YesNo, Save: ["STR", "DEX", "CON", "INT", "WIS", "CHA"]
};

export class EditorApp extends ScApp {
  static DEFAULT_OPTIONS = {
    classes: ["skill-challenges", "sc-app", "sc-editor"],
    window: { title: "SKILLCHALLENGES.Editor.Title", icon: "fa-solid fa-pen-ruler", resizable: true },
    position: { width: 980, height: 820 }
  };

  constructor(template) {
    super({ id: `sc-editor-${template.id}` });
    this.base = normalizeTemplate(clone(template));
    this.rows = exportWorkbookRows(this.base);
    this.tab = "actions";
    this.open = new Set();
    this.revalidate();
  }

  get title() { return `${game.i18n.localize("SKILLCHALLENGES.Editor.Title")}: ${this.base.name}`; }

  revalidate() {
    this.result = importWorkbook(this.rows, { labels: labels(), base: this.base });
    if (this.result.ok) this.current = carryAdvanced(this.base, this.result.template);
  }

  approachOptions(selected) {
    const L = labels();
    const SK = Object.values(L.skills), TO = Object.values(L.tools), AB = Object.values(L.abilities);
    const known = [...SK, ...TO, ...AB].includes(selected);
    return `<option value=""></option>${selected && !known ? opt(selected, selected, true) : ""}<optgroup label="${h(t("Editor.Skills"))}">${SK.map(x => opt(x, x, x === selected)).join("")}</optgroup><optgroup label="${h(t("Editor.Tools"))}">${TO.map(x => opt(x, x, x === selected)).join("")}</optgroup><optgroup label="${h(t("Editor.Abilities"))}">${AB.map(x => opt(x, x, x === selected)).join("")}</optgroup>`;
  }

  field(sheet, i, col, value, { wide = false, placeholder = "", list = null, type = "text" } = {}) {
    const name = `${sheet}|${i}|${col}`;
    const enumList = list ?? (col === "Repeat" && sheet === SHEETS.triggers ? ENUMS.Repeat : COL_ENUM[col]);
    if (enumList) return `<label class="sc-f ${wide ? "wide" : ""}"><span>${h(col)}</span><select data-change="cell" name="${h(name)}"><option value=""></option>${enumList.map(x => opt(x, x, String(value) === x)).join("")}</select></label>`;
    if (wide) return `<label class="sc-f wide"><span>${h(col)}</span><textarea data-change="cell" name="${h(name)}" rows="2" placeholder="${h(placeholder)}">${h(value ?? "")}</textarea></label>`;
    return `<label class="sc-f"><span>${h(col)}</span><input type="${type}" data-change="cell" name="${h(name)}" value="${h(value ?? "")}" placeholder="${h(placeholder)}"></label>`;
  }

  body() {
    const errs = this.result.errors.length, warns = this.result.warnings.length;
    const tabs = TABS.map(k => `<button type="button" class="sc-tab ${this.tab === k ? "active" : ""}" data-action="scTab" data-sc-tab="${k}">${h(t(`Editor.Tab.${k}`))}${k === "check" && errs ? ` (${errs})` : ""}</button>`).join("");
    const status = errs ? badge(t("Editor.Errors", { n: errs }), "warn") : warns ? badge(t("Editor.Warnings", { n: warns }), "info") : badge(t("Editor.Valid"), "ok");
    return `<div class="sc-editor-head">${tabs} <span class="sc-spacer"></span>${status} ${btn("save", t("Editor.Save"), {}, { cls: "primary", disabled: !!errs })}</div>
      <div class="sc-scroll">${this[`${this.tab}Tab`]()}</div>`;
  }

  generalTab() {
    const rows = this.rows[SHEETS.challenge];
    const defs = this.current?.defaults;
    const preview = defs ? dicePreview(defs.dice, { party: 4, helpers: "matching" }) : null;
    return `<div class="sc-grid2">${rows.map((r, i) => {
      const list = CHALLENGE_ENUM[r.Field];
      const wide = /Description|notes|text/i.test(r.Field);
      return this.field(SHEETS.challenge, i, "Value", r.Value, { list, wide }).replace(`<span>Value</span>`, `<span>${h(r.Field)}</span>`);
    }).join("")}</div>
    ${preview ? `<p class="sc-muted">${h(t("Editor.DicePreview"))}: ${h(preview.text)}</p>` : ""}`;
  }

  actionsTab() {
    const acts = this.rows[SHEETS.actions];
    const L = labels();
    const tpl = this.current ?? this.result.template;
    const cards = acts.map((r, i) => {
      const key = r.ID || `new-${i}`;
      const isOpen = this.open.has(key);
      const action = allActions(tpl).find(a => a.id === r.ID) ?? allActions(tpl)[i];
      const bandRows = action ? action.approaches.map(ap => `<div class="sc-muted">${h(ap.kind === "skill" ? L.skills[ap.key] : ap.kind === "tool" ? L.tools[ap.key] : L.abilities[ap.key])}: ${previewBands(tpl, action, ap).rows.map(b => `${h(b.label)} ${h(b.range)}`).join(" · ")}</div>`).join("") : "";
      const effRows = (this.rows[SHEETS.effects] ?? []);
      const tiers = ["Failure", "Partial", "Success", ...(String(r["Exceptional DC"]) !== "" ? ["Exceptional"] : []), "Unresolved"];
      const effInputs = tiers.map(tier => {
        const er = effRows.find(e => (e.Action === r.Name || e.Action === r.ID) && e.Tier === tier);
        return `<label class="sc-f wide"><span>${h(t("Editor.EffectsFor", { tier }))}</span><input type="text" data-change="effect" data-action-name="${h(r.Name)}" data-tier="${h(tier)}" value="${h(er?.Effects ?? "")}" placeholder="${h(t("Editor.DefaultEffects"))}"></label>`;
      }).join("");
      const slots = Array.from({ length: APPROACH_SLOTS }, (_, n) => {
        const s = n + 1;
        if (!r[`Approach ${s}`] && n > 0 && !r[`Approach ${s - 1}`]) return "";
        const showEx = this.open.has(`${key}|ex${s}`) || r[`Partial DC ${s}`] !== "" || r[`Success DC ${s}`] !== "";
        return `<div class="sc-approach"><label class="sc-f"><span>${h(t("Editor.Approach"))} ${s}</span><select data-change="cell" name="${SHEETS.actions}|${i}|Approach ${s}">${this.approachOptions(r[`Approach ${s}`])}</select></label>
          ${this.field(SHEETS.actions, i, `Abilities ${s}`, r[`Abilities ${s}`], { placeholder: "STR/CON" })}
          ${showEx ? `${this.field(SHEETS.actions, i, `Partial DC ${s}`, r[`Partial DC ${s}`], { type: "number", placeholder: t("Editor.Inherit") })}${this.field(SHEETS.actions, i, `Success DC ${s}`, r[`Success DC ${s}`], { type: "number", placeholder: t("Editor.Inherit") })}` : btn("exception", t("Editor.AddException"), { key, slot: s })}
          ${this.field(SHEETS.actions, i, `Hidden ${s}`, r[`Hidden ${s}`], { list: ENUMS.YesNo })}</div>`;
      }).join("");
      const d = this.current?.defaults?.dcs ?? {};
      return `<div class="sc-card ${isOpen ? "open" : ""}">
        <div class="sc-row"><button type="button" class="sc-link" data-action="toggle" data-key="${h(key)}">${isOpen ? "▾" : "▸"}</button>
          ${this.field(SHEETS.actions, i, "Name", r.Name)} ${this.field(SHEETS.actions, i, "Type", r.Type)} ${this.field(SHEETS.actions, i, "Rounds", r.Rounds, { placeholder: "all / 1 / 1-2" })} ${this.field(SHEETS.actions, i, "Deadline", r.Deadline, { type: "number" })}
          <span class="sc-spacer"></span>${btn("up", "↑", { i })} ${btn("down", "↓", { i })} ${btn("duplicate", t("Editor.Duplicate"), { i })} ${btn("remove", "✕", { i }, { title: t("Editor.Remove") })}</div>
        ${isOpen ? `<div class="sc-card-body">
          <div class="sc-row">${["Required", "Passable", "Hidden", "Persistent"].map(c => this.field(SHEETS.actions, i, c, r[c])).join(" ")} ${this.field(SHEETS.actions, i, "Stages", r.Stages, { type: "number" })} ${this.field(SHEETS.actions, i, "Roll visibility", r["Roll visibility"])}</div>
          <div class="sc-row">${this.field(SHEETS.actions, i, "Partial DC", r["Partial DC"], { type: "number", placeholder: `${t("Editor.Inherit")} ${d.partial ?? ""}` })} ${this.field(SHEETS.actions, i, "Success DC", r["Success DC"], { type: "number", placeholder: `${t("Editor.Inherit")} ${d.success ?? ""}` })} ${this.field(SHEETS.actions, i, "Exceptional DC", r["Exceptional DC"], { type: "number", placeholder: t("Editor.Optional") })} ${this.field(SHEETS.actions, i, "Available when", r["Available when"], { placeholder: "Flag x / Track y >= 3" })}</div>
          ${slots}
          ${bandRows}
          ${this.field(SHEETS.actions, i, "Description", r.Description, { wide: true })}
          <div class="sc-grid2">${["Failure", "Partial", "Success", "Exceptional", "Unresolved"].map(c => this.field(SHEETS.actions, i, c, r[c], { wide: true, placeholder: c === "Unresolved" ? t("Editor.UnresolvedHint") : t("Editor.DefaultText") })).join("")}</div>
          ${effInputs}
          <div class="sc-row">${this.field(SHEETS.actions, i, "Group", r.Group, { placeholder: "50% / 2" })} ${this.field(SHEETS.actions, i, "Group qualifies", r["Group qualifies"], { placeholder: "Partial, Success" })}</div>
          ${this.field(SHEETS.actions, i, "GM notes", r["GM notes"], { wide: true })}
        </div>` : ""}</div>`;
    }).join("");
    return `<div class="sc-row">${btn("addAction", t("Editor.AddAction"), { type: "Obstacle" })} ${btn("addAction", t("Editor.AddPrep"), { type: "Preparation" })}</div>
      <p class="sc-muted">${h(t("Editor.PhraseHelp"))}</p>${cards}`;
  }

  tableTab(sheet, cols) {
    const rows = this.rows[sheet] ?? [];
    return `<h3>${h(sheet)}</h3>${rows.map((r, i) => `<div class="sc-card"><div class="sc-row sc-wrap">${cols.filter(c => c !== "ID").map(c => this.field(sheet, i, c, r[c], { wide: /text|Effects|When|Text/.test(c) })).join(" ")} ${btn("removeRow", "✕", { sheet, i })}</div></div>`).join("")}
      ${btn("addRow", t("Editor.AddRow"), { sheet })}`;
  }

  consequencesTab() { return this.tableTab(SHEETS.consequences, CONSEQUENCE_COLUMNS); }

  structureTab() {
    return [
      this.tableTab(SHEETS.tracks, TRACK_COLUMNS),
      this.tableTab(SHEETS.triggers, TRIGGER_COLUMNS),
      this.tableTab(SHEETS.endings, ENDING_COLUMNS),
      this.tableTab(SHEETS.extras, EXTRA_COLUMNS),
      this.tableTab(SHEETS.fallbacks, FALLBACK_COLUMNS),
      this.tableTab(SHEETS.clues, CLUE_COLUMNS)
    ].join("");
  }

  advancedTab() {
    const json = JSON.stringify(this.current ?? this.result.template, null, 2);
    return `<p class="sc-muted">${h(t("Editor.AdvancedHint"))}</p><textarea name="json" rows="30" class="sc-json">${h(json)}</textarea>${btn("applyJSON", t("Editor.ApplyJSON"))}`;
  }

  checkTab() {
    const r = this.result;
    return `${r.errors.length ? `<h3>${h(t("Editor.ErrorsTitle"))}</h3>${errorTable(r.errors)}` : `<p>${badge(t("Editor.Valid"), "ok")}</p>`}
      ${r.warnings.length ? `<h3>${h(t("Editor.WarningsTitle"))}</h3>${errorTable(r.warnings)}` : ""}`;
  }

  onChange(kind, el) {
    if (kind === "cell") {
      const [sheet, i, col] = el.name.split("|");
      const row = this.rows[sheet][Number(i)];
      const old = row[col];
      row[col] = el.value;
      if (sheet === SHEETS.actions && col === "Name") renameInRows(this.rows, old, el.value);
    } else if (kind === "effect") {
      const name = el.dataset.actionName, tier = el.dataset.tier;
      const list = (this.rows[SHEETS.effects] ??= []);
      const idx = list.findIndex(e => e.Action === name && e.Tier === tier);
      if (!el.value.trim()) { if (idx >= 0) list.splice(idx, 1); }
      else if (idx >= 0) list[idx].Effects = el.value;
      else list.push({ Action: name, Tier: tier, Effects: el.value, Visibility: "" });
    }
    this.revalidate();
    // only re-render what depends on validation, without losing focus in text fields
    const head = this.element.querySelector(".sc-editor-head");
    if (head) {
      const errs = this.result.errors.length;
      head.querySelector("[data-action='save']").disabled = !!errs;
    }
    if (["Type", "Exceptional DC"].some(c => el.name?.endsWith(`|${c}`)) || /Approach \d$/.test(el.name ?? "")) this.render();
  }

  async onAction(action, el) {
    const d = el.dataset;
    const acts = this.rows[SHEETS.actions];
    switch (action) {
      case "scTab": this.tab = d.scTab; return this.render();
      case "toggle": this.open.has(d.key) ? this.open.delete(d.key) : this.open.add(d.key); return this.render();
      case "exception": this.open.add(`${d.key}|ex${d.slot}`); return this.render();
      case "addAction": {
        const row = Object.fromEntries(ACTION_COLUMNS.map(c => [c, ""]));
        Object.assign(row, { Name: d.type === "Preparation" ? t("Editor.NewPrep") : t("Editor.NewAction"), Type: d.type, Rounds: "all" });
        let n = 2; while (acts.some(a => a.Name === row.Name)) row.Name = `${row.Name.replace(/ \d+$/, "")} ${n++}`;
        acts.push(row);
        this.open.add(`new-${acts.length - 1}`);
        break;
      }
      case "duplicate": {
        const src = acts[Number(d.i)];
        const copy = { ...clone(src), ID: "", Name: `${src.Name} (${t("Editor.Copy")})` };
        acts.splice(Number(d.i) + 1, 0, copy);
        for (const e of (this.rows[SHEETS.effects] ?? []).filter(x => x.Action === src.Name || x.Action === src.ID)) this.rows[SHEETS.effects].push({ ...e, Action: copy.Name });
        break;
      }
      case "remove": {
        const r = acts[Number(d.i)];
        const refs = r.ID && this.current ? findReferences(this.current, r.ID) : [];
        if (refs.length) return showHTML(t("Editor.Remove"), `<p>${h(t("Editor.StillReferenced"))}</p><ul>${refs.map(x => `<li>${h(x)}</li>`).join("")}</ul>`);
        if (!(await confirmBox(t("Editor.Remove"), `<p>${h(r.Name)}</p>`))) return;
        acts.splice(Number(d.i), 1);
        this.rows[SHEETS.effects] = (this.rows[SHEETS.effects] ?? []).filter(e => e.Action !== r.Name);
        break;
      }
      case "up": case "down": {
        const i = Number(d.i), j = action === "up" ? i - 1 : i + 1;
        if (j < 0 || j >= acts.length) return;
        [acts[i], acts[j]] = [acts[j], acts[i]];
        break;
      }
      case "addRow": (this.rows[d.sheet] ??= []).push({}); break;
      case "removeRow": this.rows[d.sheet].splice(Number(d.i), 1); break;
      case "applyJSON": {
        try {
          const tpl = normalizeTemplate(JSON.parse(this.val("json")));
          tpl.id = this.base.id;
          this.base = tpl;
          this.rows = exportWorkbookRows(tpl);
        } catch (e) { return ui.notifications.error(e.message); }
        break;
      }
      case "save": {
        this.revalidate();
        if (!this.result.ok) { this.tab = "check"; return this.render(); }
        const tpl = this.current;
        tpl.id = this.base.id;
        const res = await client.libraryOp("save", { template: tpl });
        if (!res?.ok) return showHTML(t("Import.Problems"), errorTable(res?.errors ?? []));
        this.base = res.template;
        this.rows = exportWorkbookRows(this.base);
        ui.notifications.info(t("Editor.Saved"));
        break;
      }
    }
    this.revalidate();
    return this.render();
  }
}
