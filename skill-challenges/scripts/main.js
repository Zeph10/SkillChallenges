/**
 * Skill Challenges for dnd5e — module entry point.
 */
import { MODULE_ID, t } from "./foundry/constants.js";
import { registerSettings } from "./foundry/settings.js";
import { registerQueries, client } from "./foundry/client.js";
import { registerExecutorHooks } from "./foundry/executor.js";
import { authority } from "./foundry/authority.js";
import { store } from "./foundry/storage.js";
import { LibraryApp } from "./apps/library.js";
import { GMBoard } from "./apps/gm-board.js";
import { PlayerBoard } from "./apps/player-board.js";
import { PendingApp } from "./apps/pending.js";
import { chooseOne } from "./apps/base.js";
import * as engine from "./core/engine.js";

async function openBoards() {
  if (game.user.isGM) return new LibraryApp().render({ force: true });
  const runs = (await client.list().catch(() => [])).filter(r => r.status !== "archived");
  if (!runs.length) return ui.notifications.info(t("Notify.NoRuns"));
  const id = runs.length === 1 ? runs[0].id : await chooseOne(t("Board.Player"), t("Notify.WhichRun"), runs.map(r => ({ value: r.id, label: r.name })));
  if (id) PlayerBoard.open(id);
}

Hooks.once("init", () => {
  registerSettings();
  registerQueries();
  registerExecutorHooks();
  game.settings.registerMenu(MODULE_ID, "library", {
    name: "SKILLCHALLENGES.Library.Title",
    label: "SKILLCHALLENGES.Library.Open",
    hint: "SKILLCHALLENGES.Library.Hint",
    icon: "fa-solid fa-book",
    type: LibraryApp,
    restricted: true
  });
  game.keybindings.register(MODULE_ID, "open", {
    name: "SKILLCHALLENGES.Keybinding.Open",
    editable: [{ key: "KeyK", modifiers: ["Shift"] }],
    onDown: () => { openBoards(); return true; }
  });
});

Hooks.on("getSceneControlButtons", controls => {
  try {
    const tool = { name: "skillChallenges", title: "SKILLCHALLENGES.Control", icon: "fa-solid fa-mountain-sun", button: true, visible: true, order: 99, onChange: () => openBoards() };
    const tokens = Array.isArray(controls) ? controls.find(c => c.name === "token" || c.name === "tokens") : (controls.tokens ?? controls.token);
    if (!tokens) return;
    if (Array.isArray(tokens.tools)) tokens.tools.push(tool); else tokens.tools.skillChallenges = tool;
  } catch (e) { console.warn(`${MODULE_ID} | could not add scene control`, e); }
});

Hooks.once("ready", async () => {
  if (!game.system?.id || game.system.id !== "dnd5e") ui.notifications.warn(t("Notify.NotDnd5e"));
  if (game.user.isGM) {
    if (authority.isActive) await authority.load();
    else await store.ensureKey();
  }
  game.modules.get(MODULE_ID).api = {
    openLibrary: () => new LibraryApp().render({ force: true }),
    openBoard: runId => (game.user.isGM ? GMBoard.open(runId) : PlayerBoard.open(runId)),
    openPending: () => new PendingApp().render({ force: true }),
    open: openBoards,
    send: (runId, cmd) => client.send(runId, cmd),
    engine
  };
  // players: open the board automatically for an active challenge they are in
  if (!game.user.isGM) {
    const runs = await client.list().catch(() => []);
    for (const r of runs.filter(x => x.status === "active")) PlayerBoard.open(r.id);
  }
});

// authority handover: whichever GM is now the active GM loads the persisted runs
Hooks.on("userConnected", async () => {
  if (!game.user.isGM) return;
  if (authority.isActive && !authority.loaded) await authority.load();
  if (!authority.isActive && authority.loaded) { authority.loaded = false; authority.runs.clear(); }
});

Hooks.on("combatStart", async combat => {
  if (authority.isActive) await authority.combatStarted(combat);
  if (game.user.isGM && authority.isActive && authority.pendingAcrossRuns().some(x => x.occurrence?.status === "pending")) {
    ui.notifications.info(t("Notify.PendingForCombat"));
    new PendingApp().render({ force: true });
  }
});

// auto-open a player's board the first time a challenge they are in becomes active
const autoOpened = new Set();
Hooks.on(`${MODULE_ID}.view`, (runId, view) => {
  if (game.user.isGM || autoOpened.has(runId)) return;
  const any = Object.values(view.pcs ?? {})[0];
  if (any?.status === "active") { autoOpened.add(runId); if (!PlayerBoard.boards.has(runId)) PlayerBoard.open(runId); }
});

// a closed board reopens when something new needs this player (a roll, a save, a cost), with the cue
Hooks.on(`${MODULE_ID}.view`, (runId, view) => {
  if (game.user.isGM || !view?.pcs || PlayerBoard.boards.get(runId)?.rendered) return;
  for (const [pid, pc] of Object.entries(view.pcs)) {
    const keys = PlayerBoard.needsMe(pc);
    const seen = PlayerBoard.seen.get(`${runId}:${pid}`) ?? [];
    if (keys.some(k => !seen.includes(k))) {
      PlayerBoard.seen.set(`${runId}:${pid}`, keys);
      const app = PlayerBoard.open(runId, { pid });
      app._cueNow = true;
      PlayerBoard.cue(app);
      return;
    }
  }
});
