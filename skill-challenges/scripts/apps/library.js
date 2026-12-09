/**
 * GM challenge library: templates (create, duplicate, edit, import, export, start) and runs (open, archive, delete).
 */
import { ScApp, h, btn, badge, opt, chooseOne, chooseMany, confirmBox, promptText, showHTML } from "./base.js";
import { MODULE_ID, Q, t } from "../foundry/constants.js";
import { client } from "../foundry/client.js";
import { store } from "../foundry/storage.js";
import { GMBoard } from "./gm-board.js";
import { EditorApp } from "./editor.js";
import { PendingApp } from "./pending.js";
import { PlayerBoard } from "./player-board.js";
import { newFromStructure } from "../core/editor.js";
import { exportTemplate, importTemplateJSON, asCopy } from "../core/persistence.js";
import { importWorkbook, exportWorkbookRows, diffTemplates, mergeTemplates, SHEETS, ACTION_COLUMNS, APPROACH_DETAIL_COLUMNS, EFFECT_COLUMNS, CONSEQUENCE_COLUMNS, TRACK_COLUMNS, TRIGGER_COLUMNS, ENDING_COLUMNS, EXTRA_COLUMNS, FALLBACK_COLUMNS, CLUE_COLUMNS } from "../core/importer.js";
import { workbookToSheets, sheetsToWorkbook } from "../core/xlsx-adapter.js";
import { createRun } from "../core/engine.js";
import { projectForPC } from "../core/projection.js";
import { makeCtx, labels, participantFrom, candidatePCs, candidateGroups } from "../foundry/adapter.js";
import { downloadText } from "../foundry/chat.js";
import { clone } from "../core/util.js";

const COLUMNS = {
  [SHEETS.challenge]: ["Field", "Value"], [SHEETS.actions]: ACTION_COLUMNS, [SHEETS.approaches]: APPROACH_DETAIL_COLUMNS, [SHEETS.effects]: EFFECT_COLUMNS,
  [SHEETS.consequences]: CONSEQUENCE_COLUMNS, [SHEETS.tracks]: TRACK_COLUMNS, [SHEETS.triggers]: TRIGGER_COLUMNS, [SHEETS.endings]: ENDING_COLUMNS,
  [SHEETS.extras]: EXTRA_COLUMNS, [SHEETS.fallbacks]: FALLBACK_COLUMNS, [SHEETS.clues]: CLUE_COLUMNS
};

function pickFile(accept) {
  return new Promise(resolve => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = accept;
    input.onchange = () => resolve(input.files?.[0] ?? null);
    input.click();
  });
}

export function errorTable(errors) {
  return `<table class="sc-errors"><thead><tr><th>${h(t("Import.Sheet"))}</th><th>${h(t("Import.Row"))}</th><th>${h(t("Import.Field"))}</th><th>${h(t("Import.Problem"))}</th></tr></thead><tbody>${errors.map(e => `<tr><td>${h(e.sheet ?? "")}</td><td>${h(e.row ?? "")}</td><td>${h(e.field ?? e.path ?? "")}</td><td>${h(e.message)}</td></tr>`).join("")}</tbody></table>`;
}

export class LibraryApp extends ScApp {
  static DEFAULT_OPTIONS = {
    id: "sc-library",
    classes: ["skill-challenges", "sc-app", "sc-library"],
    window: { title: "SKILLCHALLENGES.Library.Title", icon: "fa-solid fa-book", resizable: true },
    position: { width: 760, height: 700 }
  };

  constructor(o = {}) {
    super(o);
    this._h1 = Hooks.on(`${MODULE_ID}.library`, () => this.rendered && this.render());
    this._h2 = Hooks.on(`${MODULE_ID}.view`, () => this.rendered && this.refreshRuns());
  }

  _onClose(o) { super._onClose?.(o); Hooks.off(`${MODULE_ID}.library`, this._h1); Hooks.off(`${MODULE_ID}.view`, this._h2); }

  async _prepareContext() {
    await client.libraryOp("list").catch(e => ui.notifications.error(e.message));
    this.runs = await client.list().catch(() => []);
    return {};
  }

  async refreshRuns() { this.runs = await client.list().catch(() => []); this.render(); }

  body() {
    const tpls = client.library ?? [];
    const runs = this.runs ?? [];
    const structures = [["blank", t("Library.Blank")], ["watchtower", "The Flooded Watchtower"], ["threats", "Eliminate the Threats"], ["obstacles", "Bypass the Obstacles"], ["find", "Find the Item"], ["endure", "Endure the Environment"], ["pursuit", "Pursuit (example)"], ["infiltration", "Infiltration (example)"]];
    const base = `modules/${MODULE_ID}/spreadsheets`;
    return `<div class="sc-scroll">
      <section><h3>${h(t("Library.Templates"))}</h3>
        <div class="sc-row"><select name="structure">${structures.map(([k, l]) => opt(k, l)).join("")}</select> ${btn("new", t("Library.New"), {}, { cls: "primary" })}
          ${btn("importJSON", t("Library.ImportJSON"))} ${btn("importXLSX", t("Library.ImportXLSX"))}</div>
        <div class="sc-row sc-muted">${h(t("Library.Workbooks"))}: <a href="${base}/skill-challenges-blank.xlsx" download>${h(t("Library.BlankWorkbook"))}</a> · <a href="${base}/flooded-watchtower.xlsx" download>${h(t("Library.ExampleWorkbook"))}</a> · <a href="${base}/six-action-example.xlsx" download>${h(t("Library.SixActionWorkbook"))}</a></div>
        <table class="sc-table"><tbody>${tpls.map(tp => `<tr><td><strong>${h(tp.name)}</strong><div class="sc-muted">${h(tp.preparations.length + tp.actions.length)} ${h(t("Library.Actions"))} · ${tp.rounds.openEnded ? "∞" : tp.rounds.count} ${h(t("Library.Rounds"))}</div></td>
          <td>${btn("start", t("Library.Start"), { id: tp.id }, { cls: "primary" })} ${btn("edit", t("Library.Edit"), { id: tp.id })} ${btn("duplicate", t("Library.Duplicate"), { id: tp.id })} ${btn("exportJSON", "JSON", { id: tp.id })} ${btn("exportXLSX", "XLSX", { id: tp.id })} ${btn("delete", t("Library.Delete"), { id: tp.id })}</td></tr>`).join("") || `<tr><td class="sc-muted">${h(t("Library.NoTemplates"))}</td></tr>`}</tbody></table>
      </section>
      <section><h3>${h(t("Library.Runs"))}</h3>
        <table class="sc-table"><tbody>${runs.map(r => `<tr><td><strong>${h(r.name)}</strong> ${badge(t(`Status.${r.status}`))} <span class="sc-muted">R${r.round} · ${h(r.phase)}</span></td>
          <td>${btn("openRun", t("Library.Open"), { id: r.id }, { cls: "primary" })} ${btn("deleteRun", t("Library.Delete"), { id: r.id })}</td></tr>`).join("") || `<tr><td class="sc-muted">${h(t("Library.NoRuns"))}</td></tr>`}</tbody></table>
        ${btn("pending", t("GM.Pending"))}
      </section>
      <section><h3>${h(t("Library.Key"))}</h3><p class="sc-muted">${h(t("Library.KeyHint"))}</p>${btn("backupKey", t("Library.BackupKey"))} ${btn("importKey", t("Library.ImportKey"))}</section>
    </div>`;
  }

  tpl(id) { return clone(client.library.find(x => x.id === id)); }

  async save(template, { force = false } = {}) {
    const res = await client.libraryOp("save", { template, force });
    if (!res?.ok) { await showHTML(t("Import.Problems"), errorTable(res?.errors ?? [{ message: res?.error?.message ?? "?" }])); return null; }
    if (res.warnings?.length) ui.notifications.info(t("Editor.SavedWithWarnings", { n: res.warnings.length }));
    return res.template;
  }

  async onAction(action, el) {
    const id = el.dataset.id;
    switch (action) {
      case "new": {
        const key = this.val("structure");
        const name = await promptText(t("Library.New"), t("GM.Name"), key === "watchtower" ? "The Flooded Watchtower" : "");
        if (name === null) return;
        const tp = newFromStructure(key === "blank" ? null : key, name || undefined);
        const saved = await this.save(tp, { force: true });
        if (saved) new EditorApp(saved).render({ force: true });
        return;
      }
      case "edit": return new EditorApp(this.tpl(id)).render({ force: true });
      case "duplicate": return this.save(asCopy(this.tpl(id), client.library.map(x => x.id)), { force: true });
      case "delete": if (await confirmBox(t("Library.Delete"), `<p>${h(t("Library.ConfirmDelete"))}</p>`)) return client.libraryOp("delete", { id }); return;
      case "exportJSON": { const tp = this.tpl(id); return downloadText(`${tp.name}.json`, JSON.stringify(exportTemplate(tp), null, 2), "application/json"); }
      case "exportXLSX": {
        const tp = this.tpl(id);
        const wb = sheetsToWorkbook(globalThis.XLSX, exportWorkbookRows(tp), COLUMNS);
        return globalThis.XLSX.writeFile(wb, `${tp.name}.xlsx`);
      }
      case "importJSON": return this.importJSON();
      case "importXLSX": return this.importXLSX();
      case "start": return new StartDialog(this.tpl(id)).render({ force: true });
      case "openRun": return GMBoard.open(id);
      case "deleteRun": if (await confirmBox(t("Library.Delete"), `<p>${h(t("Library.ConfirmDeleteRun"))}</p>`)) { await client.call(Q.library, { op: "deleteRun", runId: id }); return this.refreshRuns(); } return;
      case "pending": return new PendingApp().render({ force: true });
      case "backupKey": {
        if (!store.key) return ui.notifications.warn(t("Notify.KeyMissing"));
        return downloadText(`skill-challenges-key-${game.world.id}.txt`, store.key);
      }
      case "importKey": {
        const f = await pickFile(".txt");
        if (!f) return;
        try { await store.importKey(await f.text()); ui.notifications.info(t("Library.KeyImported")); } catch (e) { ui.notifications.error(e.message); }
        return;
      }
    }
  }

  async importJSON() {
    const f = await pickFile(".json,application/json");
    if (!f) return;
    const res = importTemplateJSON(await f.text(), { existing: client.library });
    if (!res.ok) return showHTML(t("Import.Problems"), errorTable(res.errors));
    let tp = res.template;
    if (res.collision) {
      const choice = await chooseOne(t("Import.Collision"), t("Import.CollisionText", { name: res.collision.name }), [{ value: "copy", label: t("Import.AsCopy") }, { value: "replace", label: t("Import.Replace") }]);
      if (!choice) return;
      if (choice === "copy") tp = asCopy(tp, client.library.map(x => x.id));
    }
    if (res.warnings.length) await showHTML(t("Import.Warnings"), errorTable(res.warnings));
    return this.save(tp);
  }

  async importXLSX() {
    const f = await pickFile(".xlsx");
    if (!f) return;
    if (!globalThis.XLSX) return ui.notifications.error("Spreadsheet parser not loaded.");
    const sheets = workbookToSheets(globalThis.XLSX, await f.arrayBuffer());
    // which template is this an update of?
    const preliminary = importWorkbook(sheets, { labels: labels() });
    const existing = client.library.find(x => x.id === preliminary.template.id) ?? client.library.find(x => x.name === preliminary.template.name);
    let base = null;
    if (existing) {
      const choice = await chooseOne(t("Import.Reimport"), t("Import.ReimportText", { name: existing.name }), [{ value: "merge", label: t("Import.Merge") }, { value: "copy", label: t("Import.AsCopy") }]);
      if (!choice) return;
      if (choice === "merge") base = clone(existing);
    }
    const res = importWorkbook(sheets, { labels: labels(), base, participants: candidatePCs().length || null });
    if (!res.ok) return showHTML(t("Import.Rejected"), `<p>${h(t("Import.RejectedText"))}</p>${errorTable(res.errors)}`, { width: 760 });
    if (!base) {
      const tp = existing ? asCopy(res.template, client.library.map(x => x.id)) : res.template;
      const ok = await confirmBox(t("Import.Preview"), `<p>${h(t("Import.Summary", { name: tp.name, n: tp.preparations.length + tp.actions.length }))}</p>${res.warnings.length ? `<h4>${h(t("Import.Warnings"))}</h4>${errorTable(res.warnings)}` : ""}`);
      if (ok) return this.save(tp);
      return;
    }
    const diff = diffTemplates(base, res.template);
    const list = (title, items, fmt) => items.length ? `<h4>${h(title)}</h4><ul>${items.map(x => `<li>${fmt(x)}</li>`).join("")}</ul>` : "";
    const html = list(t("Import.Added"), diff.added, x => h(x.name)) + list(t("Import.Edited"), diff.edited, x => `${h(x.name)}: ${h(x.fields.join(", "))}`) + list(t("Import.Renamed"), diff.renamed, x => `${h(x.from)} → ${h(x.to)}`) + list(t("Import.Removed"), diff.removed, x => h(x.name)) + list(t("Import.Broken"), diff.broken, x => `${h(x.in)} (${h(x.tier)}) → ${h(x.target)}`);
    const accept = await chooseMany(t("Import.Merge"), t("Import.ChooseChanges"), [...diff.added, ...diff.edited, ...diff.removed].map(x => ({ value: x.id, label: `${x.name}`, checked: true })));
    if (accept === null) return;
    const matches = {};
    for (const a of diff.ambiguous) {
      const pick = await chooseOne(t("Import.Match"), t("Import.MatchText", { name: a.oldName }), [{ value: "", label: t("Import.NotTheSame") }, ...a.candidates.map(c => ({ value: c.id, label: c.name }))]);
      if (pick) matches[pick] = a.oldId;
    }
    await showHTML(t("Import.Preview"), html || `<p>${h(t("Import.NoChanges"))}</p>`, { width: 640 });
    const merged = mergeTemplates(base, res.template, { accept, matches });
    if (!merged.ok) return showHTML(t("Import.Rejected"), `<p>${h(t("Import.Dangling"))}</p>${errorTable(merged.errors)}`);
    return this.save(merged.template);
  }
}

export class StartDialog extends ScApp {
  static DEFAULT_OPTIONS = {
    classes: ["skill-challenges", "sc-app"],
    window: { title: "SKILLCHALLENGES.Start.Title", icon: "fa-solid fa-play", resizable: true },
    position: { width: 560, height: "auto" }
  };

  static PICK_TABS = ["players", "gm", "npcs"];

  constructor(template) {
    super({ id: `sc-start-${template.id}` });
    this.template = template;
    this.selected = new Set();   // nobody is included until the GM ticks them
    this.groups = candidateGroups();
    this.tab = StartDialog.PICK_TABS.find(k => this.groups[k].length) ?? "players";
    this.filter = "";
    this.runName = template.name;
  }

  body() {
    const g = this.groups;
    const tabs = StartDialog.PICK_TABS.map(k => {
      const n = g[k].filter(x => this.selected.has(x.uuid)).length;
      return `<button type="button" class="sc-tab ${k === this.tab ? "active" : ""}" data-action="scTab" data-sc-tab="${k}">${h(t(`Start.Tab.${k}`))} <span class="sc-muted">${n ? `${n}/` : ""}${g[k].length}</span></button>`;
    }).join("");
    const list = g[this.tab];
    const f = this.filter.toLowerCase();
    const rows = list.map(x => `<label class="sc-checkbox sc-pick" data-name="${h(x.name.toLowerCase())}" ${f && !x.name.toLowerCase().includes(f) ? "hidden" : ""}>
        <input type="checkbox" data-change="pick" value="${h(x.uuid)}" ${this.selected.has(x.uuid) ? "checked" : ""}>
        ${x.img ? `<img src="${h(x.img)}" alt="" width="24" height="24" style="border:0;vertical-align:middle">` : ""} ${h(x.name)}${x.token ? ` <span class="sc-muted">(${h(t("Start.Token"))})</span>` : ""}</label>`).join("");
    const n = this.selected.size;
    return `<div class="sc-start"><h3>${h(this.template.name)}</h3>
      <label>${h(t("Start.RunName"))} <input type="text" name="runName" data-change="runName" value="${h(this.runName)}"></label>
      <p>${h(t("Start.Participants"))}</p>
      <div class="sc-switch">${tabs}</div>
      <p class="sc-muted">${h(t(`Start.TabHint.${this.tab}`))}</p>
      ${list.length > 8 ? `<input type="search" name="filter" placeholder="${h(t("Start.Filter"))}" value="${h(this.filter)}">` : ""}
      <div class="sc-scroll" style="max-height:300px;overflow:auto">${rows || `<p class="sc-muted">${h(t(`Start.Empty.${this.tab}`))}</p>`}</div>
      ${list.length ? `<div class="sc-row">${btn("all", t("Start.All"))} ${btn("none", t("Start.None"))}</div>` : ""}
      <p><strong>${h(t("Start.Count", { n }))}</strong></p>
      <p class="sc-muted">${h(t("Start.Hint"))}</p>
      <div class="sc-row">${btn("preview", t("Start.Preview"), {}, { disabled: !n })} ${btn("create", t("Start.Prepare"), {}, { disabled: !n })} ${btn("startNow", t("Start.StartNow"), {}, { cls: "primary", disabled: !n })}</div></div>`;
  }

  bind() {
    const box = this.element.querySelector('input[name="filter"]');
    box?.addEventListener("input", () => {
      this.filter = box.value;
      const f = box.value.toLowerCase();
      this.element.querySelectorAll(".sc-pick").forEach(r => { r.hidden = !!f && !r.dataset.name.includes(f); });
    });
  }

  onChange(kind, el) {
    if (kind === "runName") { this.runName = el.value; return; }
    if (kind === "pick") {
      if (el.checked) this.selected.add(el.value); else this.selected.delete(el.value);
      this.render();
    }
  }

  chosen() { return [...this.selected]; }

  async onAction(action, el) {
    if (action === "scTab") { this.tab = el.dataset.scTab; this.filter = ""; return this.render(); }
    if (action === "all" || action === "none") {
      const f = this.filter.toLowerCase();
      for (const x of this.groups[this.tab]) {
        if (f && !x.name.toLowerCase().includes(f)) continue;
        if (action === "all") this.selected.add(x.uuid); else this.selected.delete(x.uuid);
      }
      return this.render();
    }
    const parts = this.chosen();
    if (!parts.length) return ui.notifications.warn(t("Start.NoParticipants"));
    if (action === "preview") {
      const docs = [];
      for (const u of parts) { const d = await fromUuid(u); if (d) docs.push(participantFrom(d)); }
      const tmp = { participants: Object.fromEntries(docs.map(p => [p.id, p])) };
      const run = createRun(this.template, docs, makeCtx(tmp));
      const pid = docs.length === 1 ? docs[0].id : await chooseOne(t("GM.PlayerView"), t("GM.WhichPC"), docs.map(p => ({ value: p.id, label: p.name })));
      if (!pid) return;
      const view = projectForPC(run, makeCtx(run), pid, { labels: labels() });
      return new PlayerBoard({ runId: "preview", pid, preview: { pcs: { [pid]: view } } }).render({ force: true });
    }
    const res = await client.call(Q.library, { op: "start", templateId: this.template.id, participants: parts, name: this.runName, start: action === "startNow" });
    if (!res?.ok) return ui.notifications.error(res?.error?.message ?? t("Start.Failed"));
    if (res.missing?.length) ui.notifications.warn(t("Start.Missing", { n: res.missing.length }));
    this.close();
    GMBoard.open(res.runId);
  }
}
