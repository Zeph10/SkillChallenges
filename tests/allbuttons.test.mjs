/**
 * Clicks every button on every board at every stage of the Flooded Watchtower walkthrough, in a simulated browser,
 * with dialogs answered with their default values. Each click starts from the same saved state. A click may be
 * refused by the rules (a warning); it must never throw or raise an error notification. Not a Foundry test.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";

const dom = new JSDOM(`<body></body>`, { url: "https://x.test/" });
Object.assign(globalThis, { window: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement, Event: dom.window.Event });
globalThis.structuredClone ??= o => JSON.parse(JSON.stringify(o));
await import("./foundry-stubs.js");
globalThis.XLSX = (await import("xlsx")).default;

// working hooks
const H = new Map(); let hid = 0;
globalThis.Hooks = {
  on(n, f) { const id = ++hid; (H.get(n) ?? H.set(n, new Map()).get(n)).set(id, f); return id; },
  off(n, id) { H.get(n)?.delete(id); }, once(n, f) { const id = this.on(n, (...a) => { this.off(n, id); f(...a); }); },
  callAll(n, ...a) { for (const f of [...(H.get(n)?.values() ?? [])]) f(...a); }, call(n, ...a) { this.callAll(n, ...a); return true; }
};
const problems = [];
globalThis.ui.notifications = { info() {}, warn() {}, error: m => problems.push(`notification: ${m}`) };
const realConsoleError = console.error;
console.error = (...a) => problems.push(`console.error: ${a.map(x => x?.stack ?? x).join(" ")}`);
process.on("unhandledRejection", e => problems.push(`unhandled: ${e?.stack ?? e}`));

// ApplicationV2 imitation: frame click listener routes [data-action] to _onClickAction
class App {
  constructor(o = {}) { this.options = { ...this.constructor.DEFAULT_OPTIONS, ...o }; this._el = null; this._r = false; }
  get id() { return this.options.id; } get form() { return null; } get element() { return this._el; } get rendered() { return this._r; }
  async render() {
    if (!this._el) {
      this._el = document.createElement("div"); document.body.append(this._el);
      this._el.addEventListener("click", ev => { const t = ev.target.closest("[data-action]"); if (t && !t.disabled) this._onClickAction(ev, t); });
    }
    await this._prepareContext?.({});
    this._replaceHTML(await this._renderHTML({}, {}), this._el, {}); this._r = true; await this._onRender({}, {}); return this;
  }
  async close() { this._el?.remove(); this._el = null; this._r = false; this._onClose?.({}); }
}
// dialogs: build the real form from the content and answer with its defaults
const answer = ({ content = "", ok } = {}) => {
  const form = document.createElement("form"); form.innerHTML = content;
  return ok?.callback ? ok.callback(new dom.window.Event("submit"), { form }) : true;
};
foundry.applications.api = { ApplicationV2: App, DialogV2: { prompt: async o => answer(o), confirm: async () => true, wait: async () => "ok" } };
globalThis.URL.createObjectURL = () => "blob:x"; globalThis.URL.revokeObjectURL = () => {};
dom.window.HTMLAnchorElement.prototype.click = () => {};

const { PCS, driver, OWNERS } = await import("./harness.js");
const fakeActor = pc => ({
  id: pc, uuid: `Actor.${pc}`, name: pc, type: "character", documentName: "Actor", img: "",
  system: { skills: Object.fromEntries(Object.entries(PCS[pc].skills).map(([k, v]) => [k, { value: v }])), tools: Object.fromEntries(Object.entries(PCS[pc].tools).map(([k, v]) => [k, { value: v }])), abilities: Object.fromEntries(Object.entries(PCS[pc].abilities).map(([k, v]) => [k, { mod: v }])), attributes: { hp: { value: 20, max: 20, temp: 0 } } },
  effects: [], flags: {}, testUserPermission: () => false,
  getFlag(scope, key) { return this.flags?.[scope]?.[key]; }, async setFlag(scope, key, v) { (this.flags[scope] ??= {})[key] = v; },
  async update() { return this; }, async unsetFlag() {},
  calculateDamage(d) { return { amount: d.reduce((a, x) => a + (x.value ?? 0), 0), temp: 0, tempMax: 0 }; },
  async applyDamage(damages, options = {}) { const updates = {}; Hooks.callAll("dnd5e.preApplyDamage", this, 0, updates, options); return this; },
  async toggleStatusEffect() { return { documentName: "ActiveEffect", update: async () => {} }; },
  async rollSkill() { return [{ total: 12, d20: { total: 10 }, parent: null }]; },
  async rollToolCheck() { return this.rollSkill(); }, async rollAbilityCheck() { return this.rollSkill(); }, async rollSavingThrow() { return this.rollSkill(); }
});
globalThis.fromUuidSync = uuid => (uuid?.startsWith("Actor.") && PCS[uuid.slice(6)] ? fakeActor(uuid.slice(6)) : null);
globalThis.fromUuid = async uuid => fromUuidSync(uuid);
globalThis.Roll = class { constructor(f) { this.formula = f; } async evaluate() { this.total = 2; return this; } evaluateSync() { this.total = 2; return this; } };
const made = [];
globalThis.CONST = { DOCUMENT_OWNERSHIP_LEVELS: { NONE: 0, LIMITED: 1, OBSERVER: 2, OWNER: 3 } };
CONFIG.ChatMessage = { ...CONFIG.ChatMessage, documentClass: { getSpeaker: o => o, create: async d => (made.push(d), { id: "m" + made.length, ...d }) } };
CONFIG.JournalEntry = { documentClass: { create: async d => (made.push(d), { id: "j" + made.length, ...d, sheet: { render() {} } }) } };
const gmUser = { id: "gm1", isGM: true, name: "GM", active: true };
game.user = gmUser;
game.users = { activeGM: gmUser, filter: f => [gmUser].filter(f), find: () => null, get: () => gmUser, contents: [gmUser] };
game.settings.get = (m, k) => (k === "combatDefault" ? "pause" : false);
game.actors = { filter: () => [], getName: () => null, get: () => null };
game.messages = { contents: [], get: () => null };
game.combat = null;

const { authority } = await import("../skill-challenges/scripts/foundry/authority.js");
const { store } = await import("../skill-challenges/scripts/foundry/storage.js");
const { client } = await import("../skill-challenges/scripts/foundry/client.js");
const { GMBoard } = await import("../skill-challenges/scripts/apps/gm-board.js");
const { PlayerBoard } = await import("../skill-challenges/scripts/apps/player-board.js");
const { PendingApp } = await import("../skill-challenges/scripts/apps/pending.js");
const { LibraryApp, StartDialog } = await import("../skill-challenges/scripts/apps/library.js");
const { EditorApp } = await import("../skill-challenges/scripts/apps/editor.js");
const { normalizeTemplate } = await import("../skill-challenges/scripts/core/schema.js");
const { WATCHTOWER } = await import("../skill-challenges/scripts/core/examples/watchtower.js");
store.saveRun = async () => {};
store.saveLibrary = async () => {};
authority.loaded = true;

const settle = async () => { for (let i = 0; i < 8; i++) await new Promise(r => setTimeout(r, 0)); };

let current = null;
async function openApp(kind, runId, pid) {
  // close the previous app properly so its hook listeners go too
  if (current) await current.close();
  for (const b of [...GMBoard.boards.values(), ...PlayerBoard.boards.values()]) await b.close();
  for (const el of [...document.body.children]) el.remove();
  GMBoard.boards.clear(); PlayerBoard.boards.clear();
  current = await openFresh(kind, runId, pid);
  return current;
}
async function openFresh(kind, runId, pid) {
  if (kind === "gm") { const a = GMBoard.open(runId); await settle(); return a; }
  if (kind === "pc") { const a = PlayerBoard.open(runId, { pid }); await settle(); return a; }
  const a = new PendingApp(); await a.render({ force: true }); await settle(); return a;
}

function restore(snapshot) {
  const run = structuredClone(snapshot);
  authority.runs.clear();
  authority.runs.set(run.id, run);
  authority.lastPushed.clear();
  client.views.set(run.id, authority.viewFor(run, gmUser));
  return run;
}

async function clickEverything(snapshot, label) {
  const found = [];
  const targets = [["gm"], ...snapshot.order.map(p => ["pc", p]), ["pending"]];
  let clicks = 0;
  for (const [kind, pid] of targets) {
    restore(snapshot);
    const probe = await openApp(kind, snapshot.id, pid);
    const count = probe.element.querySelectorAll("[data-action]").length;
    for (let i = 0; i < count; i++) {
      restore(snapshot);
      const app = await openApp(kind, snapshot.id, pid);
      const btn = app.element.querySelectorAll("[data-action]")[i];
      if (!btn || btn.disabled) continue;
      problems.length = 0;
      if (process.env.SC_TRACE) process.stderr.write(`${label} ${kind} ${pid ?? ""} ${i}/${count} ${btn.dataset.action}\n`);
      try { btn.click(); } catch (e) { problems.push(`threw: ${e.stack}`); }
      await settle();
      clicks++;
      for (const p of problems) found.push(`${label} · ${kind}${pid ? ` ${pid}` : ""} · ${btn.dataset.action}: ${p.split("\n").slice(0, 3).join(" | ")}`);
    }
  }
  return { found, clicks };
}

test("every button in every stage of the walkthrough runs without errors", { timeout: 600000 }, async () => {
  const d = driver();
  for (const [pid, owners] of Object.entries(OWNERS)) d.run.participants[pid].owners = owners;
  const all = [];
  let total = 0;
  const only = process.env.SC_STAGES ? Number(process.env.SC_STAGES) : Infinity;
  let n = 0;
  const stage = async label => { if (++n > only) return; const r = await clickEverything(structuredClone(d.run), label); all.push(...r.found); total += r.clicks; };

  await stage("prepared");
  d.gm({ type: "start" });
  await stage("preparation");
  d.ctx.queueD4(2);
  const prep = d.as("elin", { type: "declare", actionId: "prep-tide", approachId: "investigation" });
  d.as("corin", { type: "offerAid", checkId: prep.result.checkId, approachId: "investigation" });
  await stage("prep declared with aid");
  d.as("elin", { type: "roll", checkId: prep.result.checkId });
  d.as("elin", { type: "submitResult", checkId: prep.result.checkId, nativeTotal: 13, source: "fixed" });
  for (const p of ["corin", "bram", "dara"]) d.as(p, { type: "pass" });
  d.gm({ type: "beginRounds" });
  await stage("round one");
  d.as("bram", { type: "declare", actionId: "grille", approachId: "athletics" });
  d.as("corin", { type: "declare", actionId: "grille", approachId: "athletics" });
  d.as("dara", { type: "propose", kind: "approach", actionId: "grille", approach: { kind: "tool", key: "thief" }, text: "Pick it" });
  await stage("contest and proposal");
  d.gm({ type: "resolveContest", checkId: Object.values(d.run.checks).find(c => c.pid === "bram" && c.actionId === "grille").id });
  d.ctx.queueD4(3);
  const c = Object.values(d.run.checks).find(x => x.pid === "bram" && x.status === "declared");
  d.as("corin", { type: "offerAid", checkId: c.id, approachId: "athletics" });
  d.as("bram", { type: "roll", checkId: c.id });
  await stage("rolling");
  d.as("bram", { type: "submitResult", checkId: c.id, nativeTotal: 11, source: "fixed" });
  await stage("save pending");
  const occ = Object.values(d.run.occurrences)[0];
  d.ctx.queueDamage(4);
  d.as("bram", { type: "submitSave", occurrenceId: occ.id, nativeTotal: 9, source: "fixed" });
  await stage("awaiting confirmation");
  for (const p of ["elin", "corin", "dara"]) d.as(p, { type: "pass" });
  const pv = d.gm({ type: "previewRoundClose" }).result;
  d.gm({ type: "closeRound", previewSeq: pv.previewSeq });
  await stage("round two");
  for (const p of d.run.order) d.as(p, { type: "pass" });
  d.ctx.queueDamage(3, 2);
  d.close();
  for (const p of d.run.order) d.as(p, { type: "pass" });
  d.close();
  await stage("resolved");

  console.error = realConsoleError;
  console.log(`# clicked ${total} buttons`);
  assert.ok(total > 200, `expected many clicks, got ${total}`);
  assert.deepEqual([...new Set(all)], []);
});

test("every button in the library, start window and editor (all tabs) runs without errors", { timeout: 600000 }, async () => {
  const tpl = normalizeTemplate(structuredClone(WATCHTOWER));
  const actors = ["elin", "corin"].map(p => fakeActor(p)).concat([{ ...fakeActor("elin"), id: "orc", uuid: "Actor.orc", name: "Orc", type: "npc" }]);
  game.actors = { filter: f => actors.filter(f), getName: () => null, get: id => actors.find(a => a.id === id) };
  const base = globalThis.fromUuid;
  globalThis.fromUuid = async u => actors.find(a => a.uuid === u) ?? base(u);
  globalThis.canvas = { scene: { tokens: [] }, tokens: { controlled: [] } };
  const found = [];
  let clicks = 0;
  const sweep = async (label, make, prep = async () => {}) => {
    const probe = await make(); await prep(probe); await settle();
    const count = probe.element.querySelectorAll("[data-action]").length;
    await probe.close();
    for (let i = 0; i < count; i++) {
      authority.library = { templates: [structuredClone(tpl)] };
      client.library = authority.library.templates;
      const app = await make(); await prep(app); await settle();
      const btn = app.element.querySelectorAll("[data-action]")[i];
      if (btn && !btn.disabled && !/^import|^pick/i.test(btn.dataset.action)) {
        problems.length = 0;
        try { btn.click(); } catch (e) { problems.push(`threw: ${e.stack}`); }
        await settle();
        clicks++;
        for (const p of problems) found.push(`${label} · ${btn.dataset.action}: ${p.split("\n").slice(0, 3).join(" | ")}`);
      }
      await app.close();
      for (const el of [...document.body.children]) el.remove();
    }
  };
  authority.library = { templates: [structuredClone(tpl)] };
  await sweep("library", async () => { const a = new LibraryApp(); await a.render(); return a; });
  await sweep("start (nobody ticked)", async () => { const a = new StartDialog(tpl); await a.render(); return a; });
  await sweep("start (two ticked)", async () => { const a = new StartDialog(tpl); a.selected.add("Actor.elin"); a.selected.add("Actor.orc"); await a.render(); return a; });
  for (const tab of ["general", "actions", "consequences", "structure", "advanced", "check"]) {
    await sweep(`editor ${tab}`, async () => { const a = new EditorApp(tpl); a.tab = tab; a.open.add("grille"); await a.render(); return a; });
  }
  console.log(`# clicked ${clicks} library/start/editor buttons`);
  assert.ok(clicks > 50);
  assert.deepEqual([...new Set(found)], []);
});
