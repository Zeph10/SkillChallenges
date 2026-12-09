import { JSDOM } from "jsdom";
const R = new URL("..", import.meta.url).pathname.replace(/\/$/, "");
import { test } from "node:test";
import assert from "node:assert/strict";
const dom = new JSDOM(`<body></body>`, { url: "https://x.test/" });
globalThis.window = dom.window; globalThis.structuredClone ??= o => JSON.parse(JSON.stringify(o)); globalThis.document = dom.window.document; globalThis.HTMLElement = dom.window.HTMLElement;
await import(`${R}/tests/foundry-stubs.js`);
const H = new Map(); let hid = 0;
globalThis.Hooks = { on(n, f) { const id = ++hid; (H.get(n) ?? H.set(n, new Map()).get(n)).set(id, f); return id; }, off(n, id) { H.get(n)?.delete(id); }, once(n, f) { const id = this.on(n, (...a) => { this.off(n, id); f(...a); }); }, callAll(n, ...a) { for (const f of [...(H.get(n)?.values() ?? [])]) f(...a); } };
const notes = []; globalThis.ui.notifications = { info: m => notes.push("info " + m), warn: m => notes.push("warn " + m), error: m => notes.push("error " + m) };
class App {
  constructor(o = {}) { this.options = { ...this.constructor.DEFAULT_OPTIONS, ...o }; this.rendered = false; this._el = null; }
  get id() { return this.options.id; } get form() { return null; } get element() { return this._el; }
  async render() {
    if (!this._el) { this._el = document.createElement("div"); document.body.append(this._el);
      this._el.addEventListener("click", ev => { const t = ev.target.closest("[data-action]"); if (t) this._onClickAction(ev, t); }); }
    const html = await this._renderHTML({}, {}); this._replaceHTML(html, this._el, {}); this.rendered = true; await this._onRender({}, {}); return this;
  }
  close() { this._el?.remove(); this.rendered = false; this._onClose?.({}); }
}
foundry.applications.api.ApplicationV2 = App;
const actor = (id, name, type) => ({ id, name, type, uuid: `Actor.${id}`, documentName: "Actor", img: "", hasPlayerOwner: false, testUserPermission: () => false,
  system: { skills: {}, tools: {}, abilities: { str: { mod: 2 }, dex: { mod: 1 }, con: { mod: 1 }, int: { mod: 0 }, wis: { mod: 0 }, cha: { mod: 0 } } } });
const A = [actor("f", "Fighter", "character"), actor("w", "Wizard", "character")];
game.actors = { filter: f => A.filter(f), getName: () => null };
game.user = { id: "gm1", isGM: true, name: "GM", active: true };
game.users = { activeGM: game.user, filter: f => [game.user].filter(f), find: () => null, get: () => game.user };
globalThis.fromUuid = async u => A.find(a => a.uuid === u) ?? null; globalThis.fromUuidSync = u => A.find(a => a.uuid === u) ?? null;
game.settings.get = (m, k) => (k === "combatDefault" ? "pause" : false);
const { authority } = await import(`${R}/skill-challenges/scripts/foundry/authority.js`);
const { store } = await import(`${R}/skill-challenges/scripts/foundry/storage.js`);
await import(`${R}/skill-challenges/scripts/foundry/client.js`);
const { GMBoard } = await import(`${R}/skill-challenges/scripts/apps/gm-board.js`);
const { PlayerBoard } = await import(`${R}/skill-challenges/scripts/apps/player-board.js`);
const { normalizeTemplate } = await import(`${R}/skill-challenges/scripts/core/schema.js`);
const { WATCHTOWER } = await import(`${R}/skill-challenges/scripts/core/examples/watchtower.js`);
store.saveRun = async () => {};
authority.library = { templates: [normalizeTemplate(structuredClone(WATCHTOWER))] }; authority.loaded = true;
test("buttons on the real boards drive a challenge (GM-run PCs)", async () => {
const res = await authority.startRun({ templateId: WATCHTOWER.id, participants: ["Actor.f", "Actor.w"], name: "T", start: false }, game.user);
void ("start", res.ok);
const wait = () => new Promise(r => setTimeout(r, 30));
const board = GMBoard.open(res.runId); await wait(); await wait();
const run = authority.runs.get(res.runId);
const show = app => [...app.element.querySelectorAll("[data-action]")].map(b => b.dataset.action + (b.disabled ? "(x)" : "")).join(" ");
void ("GM buttons:", show(board));
async function click(app, action, extra = "") { const b = app.element.querySelector(`[data-action="${action}"]${extra}`); assert.ok(b, `button ${action} exists`); b.click(); await wait(); await wait(); const errs = notes.splice(0).filter(n => /^(error|warn)/.test(n)); assert.deepEqual(errs, [], `${action} raised no error`); }
await click(board, "start");
void ("GM buttons:", show(board));
const pb = PlayerBoard.open(res.runId, { pid: "f" }); await wait(); await wait();
void ("PB buttons:", show(pb));
await click(pb, "pass");
{ const pw = PlayerBoard.open(res.runId, { pid: "w" }); await wait(); await wait(); await click(pw, "pass"); }
void ("GM buttons:", show(board));
await click(board, "beginRounds");
await wait();
void ("PB buttons:", show(pb));
void ("PB text:", pb.element.textContent.replace(/\s+/g, " ").slice(0, 400));
const radio = pb.element.querySelector('input[type=radio][name^="ap-"]');
radio.checked = true;
const aid = radio.name.slice(3);
await click(pb, "declare", `[data-action-id="${aid}"]`);
void ("checks:", Object.values(run.checks).map(c => `${c.pid}:${c.actionId}:${c.status}`));
for (const a of ["editDC", "revealAction", "settle"]) await click(board, a);

assert.equal(run.phase, "actions");
assert.equal(Object.values(run.checks).length, 1);
});
