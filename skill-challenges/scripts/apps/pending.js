/**
 * Pending consequences across every run, including resolved and archived ones: bind future-encounter effects to a
 * combat, link actors for spawns, confirm, waive or expire, and handle reminders for future skill challenges.
 */
import { ScApp, h, btn, badge, opt, chooseOne, promptText } from "./base.js";
import { MODULE_ID, Q, t } from "../foundry/constants.js";
import { client } from "../foundry/client.js";
import { GMBoard } from "./gm-board.js";

export class PendingApp extends ScApp {
  static DEFAULT_OPTIONS = {
    id: "sc-pending",
    classes: ["skill-challenges", "sc-app", "sc-pending"],
    window: { title: "SKILLCHALLENGES.Pending.Title", icon: "fa-solid fa-hourglass-half", resizable: true },
    position: { width: 720, height: 600 }
  };

  items = [];

  constructor(options = {}) {
    super(options);
    this._hook = Hooks.on(`${MODULE_ID}.view`, () => { if (this.rendered) this.reload(); });
  }

  _onClose(o) { super._onClose?.(o); Hooks.off(`${MODULE_ID}.view`, this._hook); }

  async reload() {
    const res = await client.call(Q.library, { op: "pending" });
    this.items = res?.items ?? [];
    this.render();
  }

  async _prepareContext(options) {
    if (!this._loaded) { this._loaded = true; const res = await client.call(Q.library, { op: "pending" }); this.items = res?.items ?? []; }
    return {};
  }

  body() {
    const combat = game.combat;
    const rows = this.items.map(it => {
      if (it.reminder) return `<li>${badge(t("GM.Reminder"), "info")} <strong>${h(it.runName)}</strong>: ${h(it.reminder.challenge)} — ${h(it.reminder.adjustment)} ${btn("reminder", t("GM.MarkHandled"), { run: it.runId, reminder: it.reminder.id })}</li>`;
      const o = it.occurrence;
      const enc = o.encounter ? ` · ${h(t("Pending.For", { name: o.encounter }))}` : "";
      const actor = o.enemies ? ` · ${h(o.enemies.actorName ?? "")}${o.enemies.actorUuid ? " ✔" : ` ${badge(t("Pending.NoActor"), "warn")}`} ×${o.enemies.count}` : "";
      return `<li><strong>${h(o.name)}</strong> ${badge(o.status)} ${o.visibility === "gm" ? "🔒" : ""} <span class="sc-muted">${h(it.runName)}${enc}${actor}</span>
        ${o.gmText ? `<div class="sc-muted">${h(o.gmText)}</div>` : ""}
        <div class="sc-row">
          ${o.status === "pending" ? btn("bind", combat ? t("Pending.BindCombat") : t("Pending.BindScene"), { run: it.runId, occ: o.id }, { cls: "primary" }) : ""}
          ${o.enemies ? btn("linkActor", t("Pending.LinkActor"), { run: it.runId, occ: o.id }) : ""}
          ${["awaiting-confirmation", "partially-applied", "applying"].includes(o.status) || o.needsReconciliation ? btn("board", t("GM.ReviewApply"), { run: it.runId }) : ""}
          ${btn("waive", t("GM.Waive"), { run: it.runId, occ: o.id })} ${btn("expire", t("Pending.Expire"), { run: it.runId, occ: o.id })}
          ${btn("handled", t("Pending.Handled"), { run: it.runId, occ: o.id }, { title: t("Pending.HandledHint") })}
        </div></li>`;
    }).join("");
    return `<div class="sc-scroll"><p class="sc-muted">${h(t("Pending.Hint"))}</p>${combat ? `<p>${h(t("Pending.CurrentCombat", { name: combat.scene?.name ?? "" }))}</p>` : ""}<ul class="sc-pending-list">${rows || `<li class="sc-muted">${h(t("Pending.None"))}</li>`}</ul>${btn("refresh", t("Pending.Refresh"))}</div>`;
  }

  async onAction(action, el) {
    const d = el.dataset;
    switch (action) {
      case "refresh": return this.reload();
      case "board": return GMBoard.open(d.run);
      case "reminder": await client.send(d.run, { type: "handleReminder", reminderId: d.reminder }); return this.reload();
      case "bind": {
        const combat = game.combat;
        const scene = combat?.scene ?? game.scenes.viewed;
        const ok = await foundry.applications.api.DialogV2.confirm({ window: { title: t("Pending.BindCombat") }, content: `<p>${h(t("Pending.BindConfirm", { scene: scene?.name ?? "?" }))}</p>` }).catch(() => false);
        if (!ok) return;
        await client.send(d.run, { type: "bindOccurrence", occurrenceId: d.occ, combatId: combat?.id ?? null, sceneId: scene?.id ?? null });
        GMBoard.open(d.run);
        return this.reload();
      }
      case "linkActor": {
        const actors = game.actors.filter(a => !a.hasPlayerOwner).map(a => ({ value: a.uuid, label: a.name }));
        const pick = await chooseOne(t("Pending.LinkActor"), t("Pending.WhichActor"), actors);
        if (!pick) return;
        await client.send(d.run, { type: "linkOccurrenceActor", occurrenceId: d.occ, actorUuid: pick, actorName: fromUuidSync(pick)?.name });
        return this.reload();
      }
      case "waive": await client.send(d.run, { type: "waiveOccurrence", occurrenceId: d.occ, reason: (await promptText(t("GM.Waive"), t("GM.Reason"))) ?? "" }); return this.reload();
      case "expire": await client.send(d.run, { type: "expireOccurrence", occurrenceId: d.occ, reason: (await promptText(t("Pending.Expire"), t("GM.Reason"))) ?? "" }); return this.reload();
      case "handled": await client.send(d.run, { type: "markNarrativeHandled", occurrenceId: d.occ }); return this.reload();
    }
  }
}
