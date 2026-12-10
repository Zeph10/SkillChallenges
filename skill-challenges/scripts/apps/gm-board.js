/**
 * GM live board: everything needed during play on one screen — who can act or Aid, every request awaiting a
 * ruling, blockers and their rulings, round-close preview, quick-add, reveals, consequences and the player view.
 */
import { ScApp, h, btn, badge, opt, promptText, chooseOne, chooseMany, confirmBox, showHTML } from "./base.js";
import { MODULE_ID, t } from "../foundry/constants.js";
import { client } from "../foundry/client.js";
import { PlayerBoard } from "./player-board.js";
import { labels, participantFrom } from "../foundry/adapter.js";
import { candidateChatRolls } from "../foundry/rolls.js";
import { describeKey } from "../core/projection.js";
import { allActions, findAction } from "../core/schema.js";
import { inWindow, availableOf } from "../core/engine.js";
import { tierLabel, previewBands } from "../core/tiers.js";
import { recaps, publishPlayerRecap, gmReportJournal, downloadText } from "../foundry/chat.js";
import { PendingApp } from "./pending.js";
import { parseEffects } from "../core/importer.js";

const ABIL = { str: "STR", dex: "DEX", con: "CON", int: "INT", wis: "WIS", cha: "CHA" };

export class GMBoard extends ScApp {
  static DEFAULT_OPTIONS = {
    classes: ["skill-challenges", "sc-app", "sc-gm"],
    window: { title: "SKILLCHALLENGES.Board.GM", icon: "fa-solid fa-chess-board", resizable: true },
    position: { width: 1040, height: 820 }
  };

  static boards = new Map();

  static open(runId) {
    let app = GMBoard.boards.get(runId);
    if (!app) { app = new GMBoard(runId); GMBoard.boards.set(runId, app); }
    app.render({ force: true });
    client.refresh(runId).catch(() => {});
    return app;
  }

  constructor(runId) {
    super({ id: `sc-gm-board-${runId}` });
    this.runId = runId;
    this._hook = Hooks.on(`${MODULE_ID}.view`, id => { if (id === this.runId && this.rendered) this.render(); });
  }

  get title() { return `${this.view?.gm?.run?.name ?? ""} — ${game.i18n.localize("SKILLCHALLENGES.Board.GM")}`; }

  _onClose(o) {
    super._onClose?.(o);
    Hooks.off(`${MODULE_ID}.view`, this._hook);
    GMBoard.boards.delete(this.runId);
  }

  get view() { return client.views.get(this.runId); }
  get run() { return this.view?.gm?.run; }

  send(cmd) { return client.send(this.runId, cmd); }

  name(pid) { return this.run?.participants?.[pid]?.name ?? pid; }

  body() {
    const v = this.view?.gm;
    if (!v) return `<div class="sc-empty">${h(t("Board.Loading"))}</div>`;
    const run = v.run;
    return `<div class="sc-gm-wrap">
      <div class="sc-gm-top">
        ${this.headerHTML(run, v)}
        ${this.timelineHTML(run)}
        ${this.nextStepHTML(run, v)}
        ${run.ending ? `<div class="sc-ending"><h3>${h(t("GM.Ending"))}</h3><strong>${h(run.ending.name)}</strong> — ${h(run.ending.playerText)}</div>` : ""}
      </div>
      <div class="sc-gm-grid">
        <div class="sc-col">
          ${this.partyHTML(run, v)}
          ${this.switchesHTML(run)}
          ${this.dicePanel(run)}
          ${this.statsHTML(run)}
          ${this.quickAddHTML(run)}
          ${this.logHTML(run)}
        </div>
        <div class="sc-col">
          ${this.blockersHTML(run, v)}
          ${this.checksHTML(run)}
          ${this.actionsHTML(run, v)}
        </div>
        <div class="sc-col sc-inbox">
          ${this.queueHTML(run, v)}
          ${this.consequencesHTML(run)}
          ${run.status === "resolved" ? this.recapPanel(run) : ""}
        </div>
      </div>
    </div>`;
  }

  phaseLabel(run) {
    return run.phase === "preparation" ? t("Phase.Preparation") : run.phase === "resolution" ? t("Phase.Resolution") : run.phase === "consequences" ? t("Phase.Consequences") : run.status === "prepared" ? t("Phase.NotStarted") : t("Phase.Round", { round: run.round, of: run.def.rounds.openEnded ? "∞" : run.def.rounds.count });
  }

  headerHTML(run, v) {
    const acted = run.order.length - this.toAct(run, v).length;
    // the one primary button: whatever moves the challenge forward next
    let primary = "";
    if (run.status === "prepared") primary = btn("start", t("GM.Start"), {}, { cls: "primary" });
    else if (run.status === "paused") primary = btn("resume", t("GM.Resume"), {}, { cls: "primary" });
    else if (run.status === "active" && run.phase === "preparation") primary = btn("beginRounds", t("GM.BeginRounds"), {}, { cls: "primary" });
    else if (run.status === "active" && ["actions", "consequences"].includes(run.phase)) primary = btn("previewClose", t("GM.CloseRoundN", { round: run.round }), {}, { cls: "primary", title: t("GM.PreviewCloseHint") });
    else if (run.status === "resolved") primary = btn("archive", t("GM.Archive"), {}, { cls: "primary" });
    const main = [
      run.status === "active" ? btn("pause", t("GM.Pause")) : "",
      btn("actAs", t("GM.ActAs"), {}, { title: t("GM.ActAsHint"), disabled: run.status === "prepared" }),
      btn("playerView", t("GM.PlayerView")),
      primary
    ].join(" ");
    const more = [
      run.status === "active" && run.phase === "actions" ? btn("openConsequences", t("GM.OpenConsequences"), {}, { cls: "ghost" }) : "",
      run.status === "active" && run.phase === "consequences" ? btn("returnToActions", t("GM.ReturnToActions"), {}, { cls: "ghost" }) : "",
      ["active", "paused"].includes(run.status) ? btn("endEarly", t("GM.EndEarly"), {}, { cls: "ghost" }) : "",
      btn("undo", t("GM.Undo"), {}, { cls: "ghost", disabled: !run.undo?.length }),
      btn("partyRest", t("GM.PartyRest"), {}, { cls: "ghost", title: t("GM.PartyRestHint") }),
      btn("pending", t("GM.Pending"), {}, { cls: "ghost" }),
      btn("combatMode", run.combat.mode === "pause" ? t("GM.CombatPause") : t("GM.CombatAlongside"), {}, { cls: "ghost", title: t("GM.CombatModeHint") })
    ].join("");
    const sub = [this.phaseLabel(run), run.status !== "active" ? t(`Status.${run.status}`) : "", ["actions", "preparation", "consequences"].includes(run.phase) && run.status === "active" ? t("GM.HaveActed", { n: acted, of: run.order.length }) : ""].filter(Boolean).join(" · ");
    return `<div class="sc-head"><div class="sc-titles"><h2>${h(run.name)}</h2><span class="sc-sub">${h(sub)}</span></div>
      <div class="sc-toolbar">${main}</div></div>
      <div class="sc-tools2">${more}</div>`;
  }

  /** Rounds across the top: what is open in each, deadlines marked, the current round highlighted. */
  timelineHTML(run) {
    const R = run.def.rounds.openEnded ? Math.max(run.round + 1, 3, ...allActions(run.def).map(a => a.deadline ?? 0)) : run.def.rounds.count;
    const short = n => (n.length > 26 ? `${n.slice(0, 25)}…` : n);
    const cells = [];
    if (run.def.phases.preparation.enabled && run.def.preparations.length) {
      const now = run.phase === "preparation";
      const done = run.def.preparations.filter(a => run.actions[a.id]?.resolved).length;
      cells.push(`<div class="sc-tl ${now ? "now" : run.round > 0 ? "past" : ""}"><b>${h(t("Phase.Preparation"))}${now ? ` · ${h(t("GM.Now"))}` : ""}</b><span>${done ? `<span class="done">✓</span> ${h(t("GM.PrepDone", { n: done }))}` : h(t("GM.PrepCount", { n: run.def.preparations.length }))}</span></div>`);
    }
    for (let r = 1; r <= R; r++) {
      const now = run.round === r && run.phase !== "preparation" && run.status !== "resolved";
      const items = run.def.actions.filter(a => inWindow(a, r)).map(a => {
        const st = run.actions[a.id];
        const mark = st?.resolved ? `<span class="done">✓</span>` : a.deadline === r ? `<span class="dl">◆</span>` : "";
        return `${h(short(a.name))}${mark ? ` ${mark}` : ""}`;
      });
      cells.push(`<div class="sc-tl ${now ? "now" : run.round > r ? "past" : ""}" title="${h(run.def.actions.filter(a => inWindow(a, r)).map(a => a.name + (a.deadline === r ? " ◆" : "")).join("\n"))}"><b>${h(t("GM.RoundN", { round: r }))}${now ? ` · ${h(t("GM.Now"))}` : ""}</b><span>${items.join(" · ") || "—"}</span></div>`);
    }
    cells.push(`<div class="sc-tl ${run.status === "resolved" ? "now" : ""}"><b>${h(t("GM.Ending"))}</b><span>${run.ending ? h(run.ending.name) : h(t("GM.EndingsPossible", { n: run.def.endings.length }))}</span></div>`);
    return `<div class="sc-timeline" role="list" aria-label="${h(t("GM.Timeline"))}">${cells.join("")}</div>`;
  }

  /** Guided next step: the single most useful thing for the GM to do now. */
  toAct(run, v) {
    const busy = new Set(Object.values(run.checks).filter(c => c.type !== "save" && ["declared", "contested", "frozen", "rolled", "held"].includes(c.status)).map(c => c.pid));
    return run.order.filter(p => v.who.find(w => w.pid === p)?.canAct && run.participants[p].readiness !== "passed" && !busy.has(p));
  }

  nextStepHTML(run, v) {
    const names = pids => pids.map(p => this.name(p)).join(", ");
    const toAct = this.toAct(run, v);
    let text, button = "", calm = false;
    if (run.status === "prepared") { text = t("Next.Prepared"); button = btn("start", t("GM.Start"), {}, { cls: "primary" }); }
    else if (run.status === "paused") { text = t("Next.Paused"); calm = true; }
    else if (run.status === "resolved") { text = t("Next.Resolved"); calm = true; }
    else if (run.status === "archived") { text = t("Next.Archived"); calm = true; }
    else if (v.pendingGM.length) {
      text = t("Next.Inbox", { what: this.describeQueue(run, v.pendingGM[0]), n: v.pendingGM.length });
      if (toAct.length) text += " " + t("Next.ThenWaiting", { names: names(toAct) });
      button = btn("focusInbox", t("Next.ShowMe"), {}, { cls: "primary" });
    } else if (v.blockers.length && !toAct.length) { text = t("Next.Blocked", { name: v.blockers[0].name }); }
    else {
      const rolling = Object.values(run.checks).filter(c => ["frozen", "declared"].includes(c.status) && c.type !== "save");
      if (rolling.length) text = t("Next.Rolling", { names: [...new Set(rolling.map(c => this.name(c.pid)))].join(", ") });
      else if (toAct.length) text = t("Next.Waiting", { names: names(toAct) });
      else if (run.phase === "preparation") { text = t("Next.PrepDone"); button = btn("beginRounds", t("GM.BeginRounds"), {}, { cls: "primary" }); }
      else { text = t("Next.Close", { round: run.round }); button = btn("previewClose", t("GM.CloseRoundN", { round: run.round }), {}, { cls: "primary" }); }
      calm = !button && !toAct.length;
    }
    return `<div class="sc-next ${calm ? "calm" : ""}" role="status"><span class="sc-dot" aria-hidden="true">${calm ? "·" : "!"}</span><span class="sc-next-text"><strong>${h(t("Next.Label"))}</strong> ${h(text)}</span>${button}</div>`;
  }

  describeQueue(run, q) {
    const act = id => findAction(run.def, id)?.name ?? "";
    switch (q.kind) {
      case "contest": return t("Next.Q.contest", { action: act(run.checks[q.checkId]?.actionId) });
      case "proposal": return t("Next.Q.proposal", { name: this.name(q.pid) });
      case "confirm": return t("Next.Q.confirm", { name: run.occurrences[q.occurrenceId]?.name ?? "" });
      case "saves": return t("Next.Q.saves", { name: run.occurrences[q.occurrenceId]?.name ?? "" });
      case "chooseEnding": return t("Next.Q.chooseEnding");
      default: return t(`Next.Q.other`);
    }
  }

  /** Status of one participant, in words, for the party list. */
  personStatus(run, w) {
    const pid = w.pid;
    const checks = Object.values(run.checks).filter(c => c.pid === pid && c.type !== "save");
    const open = checks.find(c => ["declared", "contested", "frozen", "rolled", "held"].includes(c.status));
    const owes = Object.values(run.occurrences).some(o => o.status === "awaiting-saves" && o.saves?.[pid] && o.saves[pid].status !== "done");
    const aiding = Object.values(run.checks).find(c => c.status !== "complete" && c.aid?.some(a => a.pid === pid && a.status === "reserved"));
    if (owes) return { pill: t("GM.Pill.OwesSave"), cls: "todo", detail: t("GM.Detail.OwesSave") };
    if (open) return { pill: open.status === "frozen" ? t("GM.Pill.Rolling") : open.status === "contested" ? t("GM.Pill.Contested") : t("GM.Pill.Declared"), cls: "todo", detail: findAction(run.def, open.actionId)?.name ?? "" };
    if (aiding) return { pill: t("GM.Pill.Aiding"), cls: "info", detail: t("GM.Detail.Aiding", { name: this.name(aiding.pid) }) };
    if (w.readiness === "passed") return { pill: t("Board.Passed"), cls: "", detail: t("GM.Detail.Passed") };
    if (w.readiness === "waiting") return { pill: t("Board.Waiting2"), cls: "", detail: t("GM.Detail.Waiting") };
    if (w.canAct) return { pill: t("GM.Pill.ToAct"), cls: "todo", detail: w.canAid ? t("GM.Detail.ActAid") : t("GM.Detail.Act") };
    const last = checks.filter(c => c.status === "complete").at(-1);
    return { pill: t("GM.Pill.Done"), cls: "ok", detail: last ? `${findAction(run.def, last.actionId)?.name ?? ""} · ${tierLabel(run.def, last.result?.tier)}` : "" };
  }

  queueHTML(run, v) {
    const head = `<h3 style="display:flex;align-items:center;gap:8px"><span style="flex:1">${h(t("GM.Queue"))}</span>${v.pendingGM.length ? `<span class="sc-count">${v.pendingGM.length}</span>` : ""}</h3>`;
    if (!v.pendingGM.length) return `<section class="sc-queue">${head}<div class="sc-inbox-item"><span class="sc-muted">${h(t("GM.QueueEmpty"))}</span></div></section>`;
    const item = (eyebrow, body, { accent = false } = {}) => `<div class="sc-inbox-item ${accent ? "accent" : ""}"><span class="sc-eyebrow ${accent ? "accent" : ""}">${h(eyebrow)}</span>${body}</div>`;
    const items = v.pendingGM.map(q => {
      switch (q.kind) {
        case "contest": {
          const c = run.checks[q.checkId];
          return item(t("GM.Contest"), `<div>${h(findAction(run.def, c.actionId)?.name)}: <strong>${h(this.name(c.pid))}</strong></div><div class="sc-row">${btn("contestWin", t("GM.ChooseLead"), { check: c.id }, { cls: "primary" })} ${btn("releaseClaim", t("GM.Release"), { check: c.id })}</div>`, { accent: true });
        }
        case "held": return item(t("GM.Held"), `<div>${h(this.name(q.pid))}</div><div class="sc-row">${btn("finalizeFor", t("Board.Finalize"), { check: q.checkId }, { cls: "primary" })}</div>`);
        case "poolConflict": return item(t("GM.PoolConflict"), `<div class="sc-row">${q.checks.map(cid => btn("allocate", t("GM.GiveDieTo", { name: this.name(run.checks[cid].pid) }), { check: cid })).join(" ")}</div>`, { accent: true });
        case "proposal": return this.proposalCard(run, run.proposals[q.proposalId], item);
        case "partyCost": { const c = run.costs[q.costId]; return item(t("GM.PartyCost"), `<div>${h(c.label)}</div><div class="sc-row">${btn("costGM", t("GM.PartyConsents"), { cost: c.id, accept: 1 }, { cls: "primary" })} ${btn("costGM", t("GM.PartyDeclines"), { cost: c.id, accept: 0 })}</div>`, { accent: true }); }
        case "unmetCost": { const c = run.costs[q.costId]; return item(t("GM.UnmetCost"), `<div>${h(c.label)}: ${h(c.unmetReason ?? "")}</div>`); }
        case "confirm": {
          const o = run.occurrences[q.occurrenceId];
          const saves = Object.entries(o.saves ?? {}).map(([pid, s]) => `${h(this.name(pid))} ${s.total ?? "—"} ${s.success ? "✓" : "✗"}`).join(" · ");
          const rows = Object.values(o.deliveries ?? {}).filter(d => d.status === "planned").map(d => `<div class="sc-delivery"><span>${h(d.label)}</span></div>`).join("");
          return item(`${t("GM.Consequence")} · ${o.name}`, `${saves ? `<div class="sc-muted">${saves}</div>` : ""}${rows}<div class="sc-row">${btn("confirmOcc", t("GM.ReviewApply"), { occ: o.id }, { cls: "primary" })} ${btn("waive", t("GM.Waive"), { occ: o.id }, { cls: "ghost" })}</div>`, { accent: true });
        }
        case "saves": { const o = run.occurrences[q.occurrenceId]; return item(`${t("GM.SavesPending")} · ${o.name}`, q.pending.map(p => `<div class="sc-row"><span style="flex:1">${h(this.name(p))}</span>${btn("gmSave", t("GM.RollFor"), { occ: o.id, pid: p })} ${btn("gmSaveManual", t("GM.EnterTotal"), { occ: o.id, pid: p }, { cls: "ghost" })}</div>${(() => { const b = this.saveBonusButtons(run, o, p); return b ? `<div class="sc-row sc-save-bonus">${b}</div>` : ""; })()}`).join("")); }
        case "targets": {
          const o = run.occurrences[q.occurrenceId];
          const boxes = run.order.filter(p => run.participants[p].eligible).map(p => `<label class="sc-check-inline"><input type="checkbox" name="tg-${h(o.id)}" value="${h(p)}"> ${h(this.name(p))}</label>`).join(" ");
          return item(`${t("GM.PickTargets")} · ${o.name}`, `<div class="sc-muted">${h(o.pickLabel ?? t("GM.PickCount", { n: o.pick }))}</div><div class="sc-row" style="flex-wrap:wrap">${boxes}</div><div class="sc-row">${btn("chooseTargets", t("GM.RollSaves"), { occ: o.id }, { cls: "primary" })}</div>`, { accent: true });
        }
        case "unmetLoss": { const o = run.occurrences[q.occurrenceId]; return item(t("GM.UnmetLoss"), `<div>${h(o.name)}</div><div class="sc-row">${btn("waive", t("GM.Waive"), { occ: o.id })}</div>`); }
        case "reconcile": { const o = run.occurrences[q.occurrenceId]; return item(t("GM.Reconcile"), `<div>${h(o.name)}</div><div class="sc-row">${btn("reconcileOcc", t("GM.ReviewApply"), { occ: o.id }, { cls: "primary" })}</div>`, { accent: true }); }
        case "groupAdjudication": return item(t("GM.GroupNeedsYou"), `<div class="sc-row">${["failure", "partial", "success"].map(k => btn("adjudicate", tierLabel(run.def, k), { group: q.groupId, tier: k })).join(" ")}</div>`, { accent: true });
        case "chooseEnding": return item(t("GM.ChooseEnding"), `<div class="sc-ending-choices">${q.candidates.map(id => {
          const e = run.def.endings.find(x => x.id === id);
          const note = String(e?.gmText ?? "").trim();
          return `<div class="sc-ending-choice">${btn("chooseEnding", e?.name ?? id, { ending: id }, { cls: "primary" })}${note ? `<p class="sc-ending-note">${h(note)}</p>` : ""}</div>`;
        }).join("")}</div>`, { accent: true });
        case "cycle": return item(t("GM.Cycle"), `<div>${h(q.cycles.map(c => c.chain.join(" → ")).join("; "))}</div><div class="sc-row">${btn("clearCycle", t("GM.Acknowledge"))}</div>`);
        case "reminder": return item(t("GM.Reminder"), `<div>${h(q.challenge)}: ${h(q.adjustment)}</div><div class="sc-row">${btn("handleReminder", t("GM.MarkHandled"), { reminder: q.reminderId })}</div>`);
        default: return "";
      }
    }).join("");
    return `<section class="sc-queue">${head}${items}</section>`;
  }

  /** A proposal answered right on the card: scope, who learns it and DCs inline, then Accept. */
  proposalCard(run, p, item) {
    const act = p.actionId ? findAction(run.def, p.actionId)?.name : "";
    const L = labels();
    const apl = p.approach ? (p.approach.kind === "skill" ? L.skills[p.approach.key] : p.approach.kind === "tool" ? L.tools[p.approach.key] : L.abilities[p.approach.key]) ?? p.approach.key : "";
    const kind = t(`Proposal.${p.kind === "newAction" ? "NewAction" : p.kind === "resource" ? "Resource" : p.kind === "retry" ? "Retry" : "Approach"}`);
    const inline = p.kind === "approach" ? `<div data-pform="${h(p.id)}" class="sc-stack">
        <div class="sc-segmented" role="radiogroup" aria-label="${h(t("GM.Scope"))}" style="margin:0">
          <label><input type="radio" name="scope-${h(p.id)}" value="attempt" checked> ${h(t("GM.ScopeAttemptShort"))}</label>
          <label><input type="radio" name="scope-${h(p.id)}" value="run"> ${h(t("GM.ScopeRunShort"))}</label></div>
        ${p.matchesHidden ? `<span class="sc-muted">${h(t("GM.MatchesHiddenDCs"))}</span>` : `<div class="sc-row" style="margin:0"><label class="sc-f" style="flex:1">${h(t("Board.PartialDC"))}<input type="number" name="pa-${h(p.id)}" placeholder="${h(run.def.defaults.dcs.partial)}" style="width:100%"></label><label class="sc-f" style="flex:1">${h(t("Board.SuccessDC"))}<input type="number" name="su-${h(p.id)}" placeholder="${h(run.def.defaults.dcs.success)}" style="width:100%"></label></div>`}
        <details><summary>${h(t("GM.RevealToWho", { name: this.name(p.pid) }))}</summary>${run.order.map(x => `<label class="sc-checkbox"><input type="checkbox" name="rv-${h(p.id)}" value="${h(x)}" ${x === p.pid ? "checked" : ""}> ${h(this.name(x))}</label>`).join("")}</details>
      </div>` : "";
    const buttons = p.kind === "approach"
      ? `${btn("ruleApproach", t("GM.Accept"), { p: p.id }, { cls: "primary" })} ${btn("ruleNewAction", t("GM.AsNewAction"), { p: p.id }, { cls: "ghost" })} ${btn("ruleRetry", t("GM.AsRetry"), { p: p.id }, { cls: "ghost" })} ${btn("ruleAuto", t("GM.AutoSuccess"), { p: p.id }, { cls: "ghost" })} ${btn("ruleDecline", t("GM.Decline"), { p: p.id }, { cls: "ghost danger" })}`
      : `${btn("ruleNewAction", t("GM.AsNewAction"), { p: p.id }, { cls: "primary" })} ${btn("ruleApproach", t("GM.AcceptApproach"), { p: p.id }, { cls: "ghost" })} ${btn("ruleRetry", t("GM.AsRetry"), { p: p.id }, { cls: "ghost" })} ${btn("ruleAuto", t("GM.AutoSuccess"), { p: p.id }, { cls: "ghost" })} ${btn("ruleDecline", t("GM.Decline"), { p: p.id }, { cls: "ghost danger" })}`;
    return item(`${kind} · ${this.name(p.pid)}${act ? ` · ${act}` : ""}`, `<div class="sc-quote">“${h(p.text)}”${apl ? ` ${h(t("GM.WantsToUse"))} <strong>${h(apl)}</strong>.` : ""}${p.resource ? ` <span class="sc-badge">${h(p.resource)}</span>` : ""}</div>
      ${p.matchesHidden ? `<span class="sc-badge warn">${h(t("GM.MatchesHidden", { id: p.matchesHidden }))}</span>` : ""}
      ${inline}<div class="sc-row">${buttons}</div>`, { accent: true });
  }

  blockersHTML(run, v) {
    // only once it actually holds the round: everyone has acted or passed and it is still open
    if (!v.blockers.length || this.toAct(run, v).length) return "";
    return `<section class="sc-blockers"><h3>${h(t("GM.Blocked"))}</h3><div class="sc-card accent">${v.blockers.map(b => `<div><strong>${h(b.name)}</strong>: ${h(b.reason)}<div class="sc-muted">${h(t("GM.WithActions"))}: ${b.withActions.map(x => h(x.name)).join(", ") || "—"}</div></div>`).join("")}
      <div class="sc-row">${v.rulings.fallbacks.map(f => btn("fallback", f.name, { fallback: f.id })).join(" ")}
      ${v.blockers.map(b => btn("narrative", t("GM.SettleNarrative", { name: b.name }), { "action-id": b.actionId })).join(" ")}
      ${v.rulings.failureEndings.map(e => btn("failureEnding", t("GM.UseEnding", { name: e.name }), { ending: e.id })).join(" ")}</div></div></section>`;
  }

  checksHTML(run) {
    const open = Object.values(run.checks).filter(c => ["declared", "contested", "frozen", "rolled", "held"].includes(c.status) && c.type !== "save");
    if (!open.length) return "";
    const awards = run.awards.filter(a => a.status === "active" && a.kind === "bane");
    const L = labels();
    return `<section class="sc-checks"><h3>${h(t("GM.OpenChecks"))}</h3>${open.map(c => {
      const a = findAction(run.def, c.actionId);
      const ap = a?.approaches.find(x => x.id === c.approachId);
      const apl = ap ? (ap.kind === "skill" ? L.skills[ap.key] : ap.kind === "tool" ? L.tools[ap.key] : L.abilities[ap.key]) : "";
      const bands = ap ? previewBands(run.def, a, ap).rows.map(r => `${r.label} ${r.range}`).join(" · ") : "";
      const aid = c.aid.filter(x => x.status === "reserved");
      return `<div class="sc-check"><div class="sc-card-head"><span class="sc-card-title">${h(this.name(c.pid))} · ${h(a?.name)}</span>${badge(t(`CheckStatus.${c.status}`), c.status === "contested" ? "warn" : "todo")}${c.visibility !== "public" ? badge(c.visibility, "info") : ""}</div>
        <div>${h(apl)} (${h(ABIL[c.ability] ?? "")})${c.via ? ` · <em>${h(c.via)}</em>` : ""}</div>
        <div class="sc-bands">${h(bands)}</div>
        ${aid.length ? `<div class="sc-row">${aid.map(x => `<span class="sc-chip">${h(t("GM.AidBy", { name: this.name(x.pid), kind: x.kind }))} ${btn("veto", t("GM.Veto"), { check: c.id, pid: x.pid }, { cls: "ghost danger" })}</span>`).join(" ")}</div>` : ""}
        <div class="sc-row">${awards.length && ["declared", "contested"].includes(c.status) ? `<select name="bane-${h(c.id)}">${awards.map(w => opt(w.id, `${w.owner === "gm" ? t("GM.GMPool") : this.name(w.owner)} (${w.count - w.spent})`)).join("")}</select> ${btn("bane", t("GM.AddBane"), { check: c.id })}` : ""}
          ${c.status === "declared" ? btn("rollFor", t("GM.RollFor"), { check: c.id }) : ""}
          ${["declared", "frozen"].includes(c.status) ? btn("manualResult", t("GM.EnterTotal"), { check: c.id }, { cls: "ghost", title: t("GM.ManualHint") }) : ""}
          ${["declared", "frozen"].includes(c.status) ? btn("chatResult", t("GM.AttachChat"), { check: c.id }, { cls: "ghost" }) : ""}
          ${!c.result ? btn("releaseClaim", t("GM.Release"), { check: c.id }, { cls: "ghost" }) : ""}
          ${c.status === "held" ? btn("finalizeFor", t("Board.Finalize"), { check: c.id }, { cls: "primary" }) : ""}</div></div>`;
    }).join("")}</section>`;
  }

  actionsHTML(run, v) {
    const L = labels();
    const relevant = a => {
      const st = run.actions[a.id];
      if (this.showAll) return true;
      if (run.phase === "preparation") return a.category === "preparation";
      if (a.category === "preparation") return false;
      return v.availability[a.id]?.ok || inWindow(a, run.round) || Object.values(run.checks).some(c => c.actionId === a.id && c.status !== "complete" && c.status !== "superseded") || (st && !st.resolved && a.deadline === run.round);
    };
    const list = allActions(run.def).filter(a => (!a.lever || this.showAll) && relevant(a));
    const cards = list.map(a => {
      const st = run.actions[a.id];
      const av = v.availability[a.id];
      const dueNow = a.deadline === run.round && !st.resolved && run.phase !== "preparation";
      const state = st.resolved ? badge(t("Action.Resolved"), "ok") : st.expired ? badge(t("Action.Expired"), "muted") : dueNow ? badge(t("GM.DueNow"), "warn") : av.ok ? badge(t("Action.Open"), "info") : badge(av.reason, "muted");
      const kind = `${t(`Category.${a.category}`)}${a.required ? ` · ${t("GM.Required")}` : ""}${a.category === "obstacle" && !a.passable ? ` · ${t("GM.Impassable")}` : ""}`;
      const attempts = st.attempts.map(x => `${h(this.name(x.pid))} R${x.round}: ${x.total ?? "—"} ${h(tierLabel(run.def, x.tier))}${x.adjudicated ? " (GM)" : ""}`).join(" · ");
      const chips = a.approaches.map(ap => {
        const lab = ap.label ?? (ap.kind === "skill" ? L.skills[ap.key] : ap.kind === "tool" ? L.tools[ap.key] : L.abilities[ap.key]) ?? ap.key;
        const rows = previewBands(run.def, a, ap).rows.filter(r => r.min != null && ["partial", "success"].includes(r.key)).map(r => r.min);
        return `<span class="sc-chip">${h(lab)}${rows.length ? ` <span class="sc-muted">${rows.join(" / ")}</span>` : ""}${ap.hidden ? ` · ${h(t("GM.Hidden"))}` : ""}</span>`;
      }).join("");
      const completed = Object.values(run.checks).filter(c => c.actionId === a.id && c.status === "complete");
      return `<div class="sc-action ${av.ok || st.resolved ? "" : "closed"}">
        <div class="sc-card-head"><span class="sc-card-title">${h(a.name)}</span>${a.hidden ? badge(t("GM.Hidden"), "info") : ""}${badge(kind)}${state}${a.stages > 1 ? badge(`${st.stage}/${a.stages}`) : ""}</div>
        <div class="sc-muted">${attempts || (a.deadline ? h(t("Board.Deadline", { round: a.deadline })) : "")}</div>
        <div class="sc-row">${chips}<span class="sc-spacer"></span>
          ${btn("editDC", t("GM.EditDC"), { "action-id": a.id }, { cls: "ghost" })} ${btn("revealAction", t("GM.Reveal"), { "action-id": a.id }, { cls: "ghost" })} ${a.group && av.ok ? btn("startGroup", t("GM.StartGroup"), { "action-id": a.id }, { cls: "ghost" }) : ""} ${!st.resolved ? btn("settle", t("GM.Settle"), { "action-id": a.id }, { cls: "ghost" }) : ""} ${completed.map(c => btn("correct", t("GM.Correct", { name: this.name(c.pid) }), { check: c.id }, { cls: "ghost" })).join(" ")}</div>
      </div>`;
    }).join("");
    const title = this.showAll ? t("GM.AllActions") : run.phase === "preparation" ? t("Phase.Preparation") : t("GM.ThisRound");
    return `<section class="sc-actions"><h3 style="display:flex;align-items:center"><span style="flex:1">${h(title)}</span>${btn("toggleAll", this.showAll ? t("GM.ShowThisRound") : t("GM.ShowAll"), {}, { cls: "ghost" })}</h3>
      ${cards || `<div class="sc-card sc-muted">${h(t("GM.NothingOpen"))}</div>`}</section>`;
  }

  statsHTML(run) {
    const tracks = run.def.tracks.map(tr => `<span class="sc-chip">${h(tr.name)} <strong>${run.tracks[tr.id]}</strong>${tr.max != null ? `/${tr.max}` : ""}${tr.visibility === "gm" ? " · GM" : ""}</span>`);
    const res = Object.entries(run.resources).map(([k, val]) => `<span class="sc-chip">${h(k)} <strong>${val}</strong></span>`);
    const items = run.items.filter(i => !i.lost).map(i => `<span class="sc-chip">${h(i.name)}</span>`);
    const flags = Object.entries(run.flags).map(([k, val]) => `<span class="sc-chip">${h(k)} = ${h(val)}</span>`);
    if (!tracks.length && !res.length && !items.length && !flags.length) return "";
    return `<section class="sc-state"><h3>${h(t("GM.State"))}</h3><div class="sc-stats">${[...tracks, ...res, ...items, ...flags].join("")}</div></section>`;
  }

  partyHTML(run, v) {
    const rows = v.who.map(w => {
      const s = this.personStatus(run, w);
      const p = run.participants[w.pid];
      const img = p.actorUuid ? globalThis.fromUuidSync?.(p.actorUuid)?.img : null;
      const avatar = img && !/mystery-man/.test(img) ? `<img src="${h(img)}" alt="">` : h((p.name ?? "?").slice(0, 1).toUpperCase());
      return `<div class="sc-person"><span class="sc-avatar">${avatar}</span>
        <div class="sc-who"><strong>${h(w.name)}</strong><span>${h(s.detail)}${w.condition !== "active" ? ` · ${h(t(`Condition.${w.condition}`))}` : ""}${!w.eligible ? ` · ${h(t("GM.Ineligible"))}` : ""}</span></div>
        ${badge(s.pill, s.cls)} ${btn("rosterMenu", "⋯", { pid: w.pid }, { cls: "ghost", title: t("GM.RosterHint") })}</div>${this.conditionsRow(run, w.pid)}`;
    }).join("");
    return `<section class="sc-party"><h3>${h(t("GM.Party"))}</h3><div class="sc-group-list">${rows}</div>
      <div class="sc-row">${btn("addParticipant", t("GM.AddSelected"), {}, { cls: "ghost", title: t("GM.AddSelectedHint") })} ${btn("associate", t("GM.AssociateToken"), {}, { cls: "ghost", title: t("GM.AssociateHint") })}</div></section>`;
  }

  conditionsRow(run, pid) {
    const defs = run.def.states ?? [];
    if (!defs.length) return "";
    const chips = defs.map(s => {
      const n = run.states?.[pid]?.[s.id] ?? 0;
      const lv = [...(s.levels ?? [])].filter(l => n >= l.at).sort((a, b) => b.at - a.at)[0];
      return `<span class="sc-cond ${n ? "on" : ""}" title="${h(lv?.text ?? "")}">${btn("stateDown", "−", { pid, state: s.id }, { cls: "ghost", title: t("GM.CondDown") })}<span>${h(s.short ?? s.name)} <strong>${n}</strong></span>${btn("stateUp", "+", { pid, state: s.id }, { cls: "ghost", title: t("GM.CondUp") })}</span>`;
    }).join("");
    return `<div class="sc-conds">${chips}</div>`;
  }

  switchesHTML(run) {
    const levers = allActions(run.def).filter(a => a.lever && (run.phase === "preparation" ? false : inWindow(a, run.round)));
    if (!levers.length) return "";
    const chips = levers.map(a => {
      const on = !!run.actions[a.id]?.resolved;
      return btn(on ? "leverOff" : "leverOn", `${on ? "● " : "○ "}${a.name.replace(/^GM( R\d+)?:\s*/, "")}`, { "action-id": a.id }, { cls: `sc-switch ${on ? "on" : ""}`, title: a.gmNotes ?? "" });
    }).join("");
    return `<section class="sc-switches"><h3>${h(t("GM.Switches"))}</h3><div class="sc-muted" style="font-size:12px">${h(t("GM.SwitchesHint"))}</div><div class="sc-switch-list">${chips}</div></section>`;
  }

  saveBonusButtons(run, o, pid) {
    const s = o.saves?.[pid]; if (!s) return "";
    const check = run.checks[s.checkId]; if (!check) return "";
    const used = check.benefits.filter(d => ["reserved", "held"].includes(d.status)).map(d => run.awards.find(a => a.id === d.awardId)).filter(Boolean);
    const avail = run.awards.filter(a => a.kind === "benefit" && a.status === "active" && availableOf(run, a) > 0 && (a.owner === "party" || a.owner === pid) && a.eligible?.save !== false && !a.scope && !used.includes(a));
    return [...used.map(a => `<span class="sc-chip on">✓ ${h(a.name ?? a.source)} +d4</span>`),
      ...avail.filter(a => a.eligible?.check === false).map(a => btn("saveBonus", `+ ${a.name ?? a.source} d4`, { check: check.id, award: a.id }, { cls: "ghost", title: t("GM.SaveBonusHint") }))].join(" ");
  }

  dicePanel(run) {
    const active = run.awards.filter(a => a.status === "active");
    return `<section class="sc-dice"><h3>${h(t("GM.Dice"))}</h3><div class="sc-card">
      ${active.map(a => `<div>${h(a.kind === "benefit" ? t("Board.Benefit") : a.kind === "bane" ? t("GM.Bane") : t("Board.Advantage"))} × ${a.count - a.spent} · ${h(a.owner === "party" ? t("Board.PartyPool") : a.owner === "gm" ? t("GM.GMPool") : this.name(a.owner))}${a.carryForward ? ` (${t("GM.Carry")})` : ""} <span class="sc-muted">${h(a.source)}</span></div>`).join("") || `<div class="sc-muted">${h(t("GM.NoDice"))}</div>`}
      <details><summary>${h(t("GM.GrantDie"))}</summary>
      <div class="sc-row"><select name="g-kind">${opt("benefit", t("Board.Benefit"))}${opt("bane", t("GM.Bane"))}${opt("advantage", t("Board.Advantage"))}</select>
      <select name="g-owner">${opt("party", t("Board.PartyPool"))}${opt("gm", t("GM.GMPool"))}${run.order.map(p => opt(p, this.name(p))).join("")}</select></div>
      <div class="sc-row"><input type="number" name="g-count" value="1" min="1" style="width:4em" aria-label="${h(t("GM.Count"))}"> <label class="sc-check-inline"><input type="checkbox" name="g-carry"> ${h(t("GM.Carry"))}</label> ${btn("grant", t("GM.Grant"), {}, { cls: "primary" })}</div></details></div></section>`;
  }

  quickAddHTML(run) {
    const L = labels();
    const aps = [...Object.entries(L.skills).map(([k, l]) => opt(`skill:${k}`, l)), ...Object.entries(L.tools).map(([k, l]) => opt(`tool:${k}`, l)), ...Object.entries(L.abilities).map(([k, l]) => opt(`ability:${k}`, l))].join("");
    return `<section class="sc-quick"><details><summary>${h(t("GM.QuickAdd"))}</summary><div class="sc-card">
      <div class="sc-row"><input type="text" name="q-name" placeholder="${h(t("GM.Name"))}" style="flex:1"> <select name="q-type">${["obstacle", "threat", "boon", "preparation", "consequence"].map(k => opt(k, t(`Category.${k}`))).join("")}</select></div>
      <div class="sc-row"><select name="q-ap">${aps}</select> <input type="number" name="q-partial" placeholder="${h(t("GM.PartialDC"))} ${run.def.defaults.dcs.partial}" style="width:7em"> <input type="number" name="q-success" placeholder="${h(t("GM.SuccessDC"))} ${run.def.defaults.dcs.success}" style="width:7em"></div>
      <div class="sc-row"><input type="text" name="q-effects" placeholder="${h(t("GM.EffectsPhrase"))}" style="flex:1"> <label class="sc-check-inline"><input type="checkbox" name="q-hidden"> ${h(t("GM.Hidden"))}</label></div>
      <div class="sc-row"><select name="q-scope">${opt("run", t("GM.ScopeRun"))}${opt("attempt", t("GM.ScopeAttempt"))}</select> ${btn("quickAdd", t("GM.Add"), {}, { cls: "primary" })}</div>
      <p class="sc-muted">${h(t("GM.QuickAddHint"))}</p></div></details></section>`;
  }

  consequencesHTML(run) {
    const list = Object.values(run.occurrences);
    if (!list.length) return "";
    const cls = s => (s === "applied" ? "ok" : ["waived", "expired", "superseded"].includes(s) ? "muted" : "warn");
    return `<section class="sc-occ"><h3>${h(t("GM.Consequences"))}</h3><div class="sc-group-list">${list.map(o => `<div><div class="sc-card-head" style="margin:0"><span class="sc-card-title" style="font-size:13px">${h(o.name)}</span>${badge(game.i18n.has(`SKILLCHALLENGES.OccStatus.${o.status}`) ? t(`OccStatus.${o.status}`) : o.status, cls(o.status))}${o.visibility !== "public" ? badge(o.visibility, "info") : ""}</div>
      <div class="sc-muted">${h(o.targets.map(x => x.name).join(", "))}${o.encounter ? ` · ${h(o.encounter)}` : ""}</div>
      <div class="sc-row" style="margin:4px 0 0">${o.status === "awaiting-confirmation" || o.status === "partially-applied" ? btn("confirmOcc", t("GM.ReviewApply"), { occ: o.id }, { cls: "primary" }) : ""} ${o.status === "pending" ? btn("pending", t("GM.Bind"), {}, { cls: "ghost" }) : ""} ${!["applied", "waived", "expired"].includes(o.status) ? btn("waive", t("GM.Waive"), { occ: o.id }, { cls: "ghost" }) : ""} ${o.visibility !== "public" ? btn("revealOcc", t("GM.Reveal"), { occ: o.id }, { cls: "ghost" }) : ""}</div></div>`).join("")}</div></section>`;
  }

  recapPanel(run) {
    const r = recaps(run);
    return `<section class="sc-recap"><h3>${h(t("GM.Recap"))}</h3><div class="sc-card">
      <label class="sc-f wide">${h(t("GM.PlayerRecap"))}<textarea name="recap-player" rows="7">${h(r.player)}</textarea></label>
      <div class="sc-row">${btn("recapChat", t("GM.PostChat"), {}, { cls: "primary" })} ${btn("recapJournal", t("GM.PostJournal"))}</div>
      <label class="sc-f wide">${h(t("GM.GMReport"))}<textarea name="recap-gm" rows="7">${h(r.gm)}</textarea></label>
      <div class="sc-row">${btn("gmDownload", t("GM.Download"))} ${btn("gmJournal", t("GM.GMJournal"), {}, { title: t("GM.GMJournalHint") })} ${btn("exportRun", t("GM.ExportRun"), {}, { cls: "ghost" })}</div></div></section>`;
  }

  logHTML(run) {
    return `<section class="sc-log"><details><summary>${h(t("Board.Log"))}</summary><ul>${run.log.slice(-80).reverse().map(e => `<li>${e.gmOnly ? "🔒 " : ""}R${e.round} ${h(e.type)} <span>${h(JSON.stringify(e.data).slice(0, 140))}</span></li>`).join("")}</ul></details></section>`;
  }

  /* ------------------------------------------------------------ */

  async onAction(action, el) {
    const run = this.run;
    const d = el.dataset;
    switch (action) {
      case "start": return this.send({ type: "start" });
      case "toggleAll": this.showAll = !this.showAll; return this.render();
      case "focusInbox": {
        const box = this.element.querySelector(".sc-inbox");
        if (box) box.scrollTop = 0;
        const first = box?.querySelector(".sc-inbox-item.accent, .sc-inbox-item");
        first?.animate?.([{ boxShadow: "0 0 0 0 rgba(255,159,10,.6)" }, { boxShadow: "0 0 0 10px rgba(255,159,10,0)" }], { duration: 900 });
        return first?.querySelector("button.primary")?.focus();
      }
      case "beginRounds": return this.send({ type: "beginRounds" });
      case "openConsequences": return this.send({ type: "openConsequences" });
      case "returnToActions": return this.send({ type: "returnToActions" });
      case "pause": return this.send({ type: "pause" });
      case "resume": return this.send({ type: "resume" });
      case "archive": {
        if (!(await confirmBox(t("GM.Archive"), `<p>${h(t("GM.ArchiveConfirm"))}</p>`))) return;
        return this.send({ type: "archive" });
      }
      case "combatMode": return this.send({ type: "setCombatMode", mode: run.combat.mode === "pause" ? "alongside" : "pause" });
      case "previewClose": return this.previewClose();
      case "endEarly": return this.endEarly();
      case "partyRest": {
        const p = await this.send({ type: "partyRestPreview" });
        if (!p?.ok) return;
        const ok = await confirmBox(t("GM.PartyRest"), `<p>${h(t("GM.RestWillExpire", { n: p.result.awards.length }))}</p><ul>${p.result.awards.map(a => `<li>${h(a.kind)} × ${a.remaining} (${h(a.owner)})</li>`).join("")}</ul>${p.result.reservations.length ? `<p>${h(t("GM.RestReservations", { n: p.result.reservations.length }))}</p>` : ""}`);
        if (ok) return this.send({ type: "partyRest" });
        return;
      }
      case "undo": {
        const p = await this.send({ type: "undoPreview" });
        if (!p?.ok) return;
        const r = p.result;
        const html = `<p>${h(t("GM.UndoTarget", { type: r.target.type }))}</p>
          <p>${h(t("GM.UndoDependents"))}: ${r.dependent.map(x => h(x.type)).join(", ") || "—"}</p>
          <p>${h(t("GM.UndoSpends"))}: ${r.spends.length} · ${h(t("GM.UndoQueued"))}: ${r.queued.map(x => h(x.name)).join(", ") || "—"}</p>
          <p class="warn">${h(t("GM.UndoWorld"))}: ${r.worldChanges.map(x => h(x.label ?? x.slot)).join(", ") || "—"}</p>
          <p class="warn">${h(t("GM.UndoDisclosures"))}: ${r.disclosures.map(x => `${h(this.name(x.pid))}: ${h(describeKey(run, x.key))}`).join("; ") || "—"}</p>
          <p class="sc-muted">${h(t("GM.UndoNote"))}</p>`;
        if (await confirmBox(t("GM.Undo"), html)) {
          const reason = await promptText(t("GM.Undo"), t("GM.Reason"), "");
          return this.send({ type: "undo", reason });
        }
        return;
      }
      case "actAs": {
        // the GM's view carries every PC, so the live board can act for any of them (GM-run PCs and NPCs especially)
        const order = run.order;
        const unowned = order.filter(p => !(run.participants?.[p]?.owners?.length));
        const pick = order.length === 1 ? order[0] : await chooseOne(t("GM.ActAs"), t("GM.WhichPC"), [...unowned, ...order.filter(p => !unowned.includes(p))].map(p => ({ value: p, label: this.name(p) + (unowned.includes(p) ? "" : ` (${t("GM.PlayerOwned")})`) })));
        if (!pick) return;
        return PlayerBoard.open(this.runId, { pid: pick });
      }
      case "playerView": {
        const pid = await chooseOne(t("GM.PlayerView"), t("GM.WhichPC"), run.order.map(p => ({ value: p, label: this.name(p) })));
        if (!pid) return;
        const app = new PlayerBoard({ runId: this.runId, pid, preview: { pcs: { [pid]: this.view.pcs[pid] } } });
        return app.render({ force: true });
      }
      case "pending": return new PendingApp().render({ force: true });
      case "contestWin": return this.send({ type: "resolveContest", checkId: d.check });
      case "releaseClaim": return this.send({ type: "releaseClaim", checkId: d.check, reason: await promptText(t("GM.Release"), t("GM.Reason")) ?? "" });
      case "finalizeFor": return this.send({ type: "finalize", checkId: d.check });
      case "allocate": return this.send({ type: "allocatePoolDie", checkId: d.check });
      case "costGM": return this.send({ type: "decideCost", costId: d.cost, accept: d.accept === "1", consent: "party" });
      case "confirmOcc": return this.confirmOccurrence(d.occ);
      case "reconcileOcc": return this.reconcileOccurrence(d.occ);
      case "waive": return this.send({ type: "waiveOccurrence", occurrenceId: d.occ, reason: await promptText(t("GM.Waive"), t("GM.Reason")) ?? "" });
      case "revealOcc": {
        const to = await chooseMany(t("GM.Reveal"), t("GM.RevealTo"), [{ value: "party", label: t("Board.Party") }, ...run.order.map(p => ({ value: p, label: this.name(p) }))]);
        if (!to?.length) return;
        return this.send({ type: "reveal", key: `occ:${d.occ}`, to: to.includes("party") ? "party" : to });
      }
      case "stateUp": return this.send({ type: "setState", pid: d.pid, state: d.state, delta: 1 });
      case "stateDown": return this.send({ type: "setState", pid: d.pid, state: d.state, delta: -1 });
      case "leverOn": return this.send({ type: "settleNarratively", actionId: d.actionId, reason: "switch" });
      case "leverOff": return this.send({ type: "unsettleAction", actionId: d.actionId });
      case "saveBonus": return this.send({ type: "requestBenefit", pid: run.checks[d.check]?.pid, checkId: d.check, awardId: d.award, count: 1 });
      case "chooseTargets": {
        const pids = [...this.element.querySelectorAll(`input[name="tg-${d.occ}"]:checked`)].map(x => x.value);
        if (!pids.length) return ui.notifications.warn(t("GM.PickSomeone"));
        return this.send({ type: "chooseTargets", occurrenceId: d.occ, pids });
      }
      case "gmSave": {
        // GM rolls natively for an NPC or absent player
        const o = run.occurrences[d.occ];
        const checkId = o.saves[d.pid].checkId;
        return client.rollCheck(this.runId, checkId);
      }
      case "gmSaveManual": {
        const total = await promptText(t("GM.EnterTotal"), t("GM.ManualHint"));
        if (total == null || total === "") return;
        return this.send({ type: "submitSave", occurrenceId: d.occ, pid: d.pid, nativeTotal: Number(total), source: "manual" });
      }
      case "adjudicate": return this.send({ type: "adjudicateGroup", groupId: d.group, tier: d.tier });
      case "chooseEnding": return this.send({ type: "chooseEnding", endingId: d.ending });
      case "clearCycle": return this.send({ type: "clearCycle" });
      case "handleReminder": return this.send({ type: "handleReminder", reminderId: d.reminder });
      case "fallback": return this.fallback(d.fallback);
      case "narrative": {
        const reason = await promptText(t("GM.SettleNarrative", { name: "" }), t("GM.Reason"));
        if (reason === null) return;
        const p = await this.send({ type: "previewFallback", kind: "narrative", actionId: d.actionId, reason });
        if (!p?.ok) return;
        return this.send({ type: "applyFallback", kind: "narrative", actionId: d.actionId, reason, previewSeq: p.result.previewSeq });
      }
      case "failureEnding": {
        const p = await this.send({ type: "previewFallback", kind: "failureEnding", endingId: d.ending });
        if (!p?.ok) return;
        if (await confirmBox(t("GM.UseEnding", { name: "" }), `<p>${h(t("GM.ConfirmEnding"))}</p>`)) return this.send({ type: "applyFallback", kind: "failureEnding", endingId: d.ending, previewSeq: p.result.previewSeq });
        return;
      }
      case "ruleDecline": return this.send({ type: "ruleProposal", proposalId: d.p, decision: "decline", reason: (await promptText(t("GM.Decline"), t("GM.ReasonPlayer"))) ?? "" });
      case "ruleRetry": {
        const exc = await confirmBox(t("GM.AsRetry"), `<p>${h(t("GM.RetryQuestion"))}</p>`);
        const reason = (await promptText(t("GM.AsRetry"), t("GM.Reason"))) ?? "";
        return this.send({ type: "ruleProposal", proposalId: d.p, decision: "retry", exception: !!exc, reason });
      }
      case "ruleApproach": {
        const p = run.proposals[d.p];
        // answered inline on the card: no dialog at all
        const form = this.element.querySelector(`[data-pform="${d.p}"]`);
        if (form) {
          const num = n => { const v = form.querySelector(`[name="${n}-${d.p}"]`)?.value; return v ? Number(v) : null; };
          const scope = form.querySelector(`input[name="scope-${d.p}"]:checked`)?.value ?? "attempt";
          const reveal = [...form.querySelectorAll(`input[name="rv-${d.p}"]:checked`)].map(i => i.value);
          const spec = p.approach ?? {};
          const approach = p.matchesHidden ? undefined : { kind: spec.kind ?? "skill", key: spec.key ?? "ath", abilities: [], dcs: { partial: num("pa"), success: num("su") } };
          return this.send({ type: "ruleProposal", proposalId: d.p, decision: "approach", scope, revealTo: reveal.length ? reveal : [p.pid], approach });
        }
        // otherwise one dialog: scope, who learns it, and (for a new approach) its DCs
        const who = run.order.map(x => `<label class="sc-checkbox"><input type="checkbox" name="reveal" value="${h(x)}" ${x === p.pid ? "checked" : ""}> ${h(this.name(x))}</label>`).join("");
        const dcs = p.matchesHidden ? `<p class="sc-muted">${h(t("GM.MatchesHiddenDCs"))}</p>` : `<div class="sc-row"><label class="sc-f"><span>${h(t("Board.PartialDC"))}</span><input type="number" name="partial" placeholder="${h(t("Editor.Inherit"))}"></label> <label class="sc-f"><span>${h(t("Board.SuccessDC"))}</span><input type="number" name="success" placeholder="${h(t("Editor.Inherit"))}"></label></div>`;
        const content = `<div class="skill-challenges sc-dialog">
          <p><strong>${h(this.name(p.pid))}</strong>: ${h(p.text)}</p>
          <fieldset><legend>${h(t("GM.Scope"))}</legend>
            <label class="sc-checkbox"><input type="radio" name="scope" value="attempt" checked> ${h(t("GM.ScopeAttempt"))}</label>
            <label class="sc-checkbox"><input type="radio" name="scope" value="run"> ${h(t("GM.ScopeRun"))}</label></fieldset>
          <fieldset><legend>${h(t("GM.RevealTo"))}</legend>${who}</fieldset>
          ${dcs}</div>`;
        const res = await foundry.applications.api.DialogV2.prompt({
          window: { title: t("GM.AcceptApproach") }, content,
          ok: { label: t("GM.AcceptApproach"), callback: (ev, button) => {
            const f = button.form;
            const num = n => (f.elements[n]?.value ? Number(f.elements[n].value) : null);
            return { scope: f.querySelector('input[name="scope"]:checked')?.value ?? "attempt", reveal: [...f.querySelectorAll('input[name="reveal"]:checked')].map(i => i.value), partial: num("partial"), success: num("success") };
          } }
        }).catch(() => null);
        if (!res) return;
        let approach;
        if (!p.matchesHidden) {
          const spec = p.approach ?? {};
          approach = { kind: spec.kind ?? "skill", key: spec.key ?? "ath", abilities: [], dcs: { partial: res.partial, success: res.success } };
        }
        return this.send({ type: "ruleProposal", proposalId: d.p, decision: "approach", scope: res.scope, revealTo: res.reveal.length ? res.reveal : [p.pid], approach });
      }
      case "ruleNewAction": {
        const p = run.proposals[d.p];
        const name = await promptText(t("GM.AsNewAction"), t("GM.Name"), p.name ?? p.text.slice(0, 40));
        if (!name) return;
        const apSel = p.approach ?? { kind: "ability", key: "str" };
        const effects = await promptText(t("GM.AsNewAction"), t("GM.EffectsPhrase"), p.actionId ? `Resolve ${findAction(run.def, p.actionId)?.name}; Resolve` : "Resolve");
        const parsed = this.parsePhrases(effects ?? "");
        if (!parsed) return;
        return this.send({ type: "ruleProposal", proposalId: d.p, decision: "newAction", scope: "attempt", action: { name, category: "obstacle", approaches: [{ id: "ap1", ...apSel, abilities: apSel.kind === "ability" ? [apSel.key] : [] }], outcomes: { success: { text: "", effects: parsed }, partial: { text: "", effects: [] }, failure: { text: "", effects: [] } } } });
      }
      case "ruleAuto": {
        const tier = await chooseOne(t("GM.AutoSuccess"), t("GM.AutoTier"), ["success", "partial", "exceptional"].map(k => ({ value: k, label: tierLabel(run.def, k) })));
        if (!tier) return;
        return this.send({ type: "ruleProposal", proposalId: d.p, decision: "autoSuccess", tier, reason: t("GM.ResourceRuling") });
      }
      case "veto": return this.send({ type: "vetoAid", checkId: d.check, pid: d.pid, reason: (await promptText(t("GM.Veto"), t("GM.ReasonPlayer"))) ?? "" });
      case "bane": return this.send({ type: "addBane", checkId: d.check, awardId: this.val(`bane-${d.check}`) });
      case "rollFor": return client.rollCheck(this.runId, d.check);
      case "manualResult": {
        const total = await promptText(t("GM.EnterTotal"), t("GM.ManualHint"));
        if (total == null || total === "") return;
        const c = run.checks[d.check];
        if (c.status === "declared") { const f = await this.send({ type: "roll", checkId: d.check }); if (!f?.ok) return; }
        return this.send({ type: "submitResult", checkId: d.check, nativeTotal: Number(total), source: "manual" });
      }
      case "chatResult": {
        const c = run.checks[d.check];
        const rolls = candidateChatRolls(run, c.pid, { since: c.frozen?.at ?? Date.now() });
        if (!rolls.length) return ui.notifications.warn(t("Board.NoChatRolls"));
        const pick = await chooseOne(t("GM.AttachChat"), t("Board.AttachPick"), rolls.map(r => ({ value: r.key, label: `${r.total} — ${r.flavor.replace(/<[^>]+>/g, "")}${r.before ? ` (${t("Board.BeforeFreeze")})` : ""}` })));
        if (!pick) return;
        if (c.status === "declared") { const f = await this.send({ type: "roll", checkId: d.check }); if (!f?.ok) return; }
        const r = rolls.find(x => x.key === pick);
        return this.send({ type: "submitResult", checkId: d.check, source: "chat", messageId: r.messageId, resultKey: r.key, nativeTotal: r.total, d20: r.d20 });
      }
      case "correct": {
        const c = run.checks[d.check];
        const total = await promptText(t("GM.Correct", { name: this.name(c.pid) }), t("GM.CorrectPrompt"), String(c.result?.nativeTotal ?? ""));
        if (total === null) return;
        const reason = await promptText(t("GM.Correct", { name: "" }), t("GM.Reason"));
        const apply = await confirmBox(t("GM.Correct", { name: "" }), `<p>${h(t("GM.ApplyNewOutcome"))}</p>`);
        const res = await this.send({ type: "gmCorrection", checkId: d.check, nativeTotal: Number(total), reason, applyNewOutcome: !!apply });
        if (res?.ok && res.result.reconcile?.length) await showHTML(t("GM.Reconcile"), `<p>${h(t("GM.CorrectionReconcile"))}</p><ul>${res.result.reconcile.map(x => `<li>${h(x.type)} ${h(JSON.stringify(x.data))}</li>`).join("")}</ul>`);
        return;
      }
      case "editDC": return this.editDC(d.actionId);
      case "revealAction": return this.revealFor(d.actionId);
      case "startGroup": return this.send({ type: "startGroup", actionId: d.actionId });
      case "settle": {
        const reason = await promptText(t("GM.Settle"), t("GM.Reason"));
        if (reason === null) return;
        return this.send({ type: "settleNarratively", actionId: d.actionId, reason });
      }
      case "rosterMenu": return this.rosterMenu(d.pid);
      case "addParticipant": {
        const tokens = canvas.tokens?.controlled ?? [];
        if (!tokens.length) return ui.notifications.warn(t("GM.SelectTokens"));
        for (const tk of tokens) {
          const p = participantFrom(tk.document);
          const main = await confirmBox(t("GM.AddSelected"), `<p>${h(t("GM.GiveAction", { name: p.name }))}</p>`);
          await this.send({ type: "addParticipant", participant: p, main: !!main, aid: true });
        }
        return;
      }
      case "associate": {
        const tk = canvas.tokens?.controlled?.[0];
        if (!tk) return ui.notifications.warn(t("GM.SelectTokens"));
        const pid = await chooseOne(t("GM.AssociateToken"), t("GM.WhichPC"), run.order.map(p => ({ value: p, label: this.name(p) })));
        if (pid) return this.send({ type: "associateToken", pid, tokenUuid: tk.document.uuid, actorUuid: tk.actor?.uuid });
        return;
      }
      case "grant": return this.send({ type: "grantAward", award: { kind: this.val("g-kind"), owner: this.val("g-owner"), count: Number(this.val("g-count") || 1), carryForward: this.val("g-carry") } });
      case "quickAdd": return this.quickAdd();
      case "recapChat": {
        await publishPlayerRecap(run, this.val("recap-player"), { where: "chat" });
        return ui.notifications.info(t("GM.RecapPosted"));
      }
      case "recapJournal": {
        const j = await publishPlayerRecap(run, this.val("recap-player"), { where: "journal" });
        ui.notifications.info(t("GM.JournalCreated", { name: j?.name ?? "" }));
        return j?.sheet?.render({ force: true });
      }
      case "gmDownload": return downloadText(`${run.name} - GM report.txt`, this.val("recap-gm"));
      case "gmJournal": {
        const j = await gmReportJournal(run, this.val("recap-gm"));
        ui.notifications.info(t("GM.JournalCreated", { name: j?.name ?? "" }));
        return j?.sheet?.render({ force: true });
      }
      case "exportRun": {
        const { exportRun } = await import("../core/persistence.js");
        return downloadText(`${run.name} - run.json`, JSON.stringify(exportRun(run), null, 2), "application/json");
      }
    }
  }

  parsePhrases(text) {
    const { refsFromRun } = this;
    const refs = refsFromRun.call(this);
    const { effects, errors } = parseEffects(text, refs, {});
    if (errors.length) { ui.notifications.error(errors.join(" ")); return null; }
    return effects;
  }

  refsFromRun() {
    const run = this.run;
    const map = { tables: {} };
    const reg = (kind, id, name) => {
      const tbl = (map.tables[kind] ??= { byId: new Map(), byName: new Map() });
      tbl.byId.set(id, id);
      const k = String(name ?? "").toLowerCase();
      tbl.byName.set(k, [...(tbl.byName.get(k) ?? []), id]);
    };
    for (const a of allActions(run.def)) { reg("action", a.id, a.name); for (const ap of a.approaches) reg(`approach:${a.id}`, ap.id, ap.id); }
    for (const c of run.def.consequences) reg("consequence", c.id, c.name);
    for (const tr of run.def.tracks) reg("track", tr.id, tr.name);
    for (const tr of run.def.triggers) reg("trigger", tr.id, tr.name ?? tr.id);
    for (const c of run.def.texts) reg("clue", c.id, c.title);
    return {
      resolve(kind, text) {
        const tbl = map.tables[kind];
        const s = String(text ?? "").trim();
        if (!tbl) return { error: `Unknown ${kind} "${s}".` };
        if (tbl.byId.has(s)) return { id: s };
        const hits = tbl.byName.get(s.toLowerCase()) ?? [];
        if (hits.length === 1) return { id: hits[0] };
        return { error: hits.length ? `"${s}" is ambiguous.` : `Unknown ${kind} "${s}".` };
      }
    };
  }

  async quickAdd() {
    const name = this.val("q-name");
    if (!name) return ui.notifications.warn(t("GM.NeedName"));
    const type = this.val("q-type");
    if (type === "consequence") {
      return this.send({ type: "quickAdd", kind: "consequence", data: { name, targets: "lead", timing: "immediate", narrative: this.val("q-effects") || name, visibility: this.val("q-hidden") ? "gm" : "public" } });
    }
    const [kind, key] = this.val("q-ap").split(":");
    const dcs = {};
    if (this.val("q-partial")) dcs.partial = Number(this.val("q-partial"));
    if (this.val("q-success")) dcs.success = Number(this.val("q-success"));
    const effText = this.val("q-effects");
    const data = { name, category: type, hidden: this.val("q-hidden"), approaches: [{ id: "ap1", kind, key, abilities: kind === "ability" ? [key] : [], dcs }] };
    if (effText) {
      const eff = this.parsePhrases(effText);
      if (!eff) return;
      data.outcomes = { success: { text: "", effects: eff } };
    }
    return this.send({ type: "quickAdd", kind: type === "preparation" ? "preparation" : "action", scope: this.val("q-scope"), data });
  }

  async editDC(actionId) {
    const a = findAction(this.run.def, actionId);
    const html = a.approaches.map(ap => {
      const rows = previewBands(this.run.def, a, ap).rows.filter(r => r.min !== null);
      return `<fieldset><legend>${h(ap.kind)}:${h(ap.key)}</legend>${rows.map(r => `<label>${h(r.label)} <input type="number" name="${h(ap.id)}|${h(r.key)}" value="${r.min}"></label>`).join(" ")}</fieldset>`;
    }).join("");
    const result = await foundry.applications.api.DialogV2.prompt({
      window: { title: `${t("GM.EditDC")}: ${a.name}` },
      content: `<div class="skill-challenges sc-dialog"><p class="sc-muted">${h(t("GM.EditDCHint"))}</p>${html}</div>`,
      ok: { label: t("UI.OK"), callback: (ev, button) => Object.fromEntries([...button.form.querySelectorAll("input")].map(i => [i.name, i.value])) }
    }).catch(() => null);
    if (!result) return;
    const approaches = {};
    for (const [k, v] of Object.entries(result)) {
      const [apId, tier] = k.split("|");
      const current = previewBands(this.run.def, a, a.approaches.find(x => x.id === apId)).rows.find(r => r.key === tier)?.min;
      if (Number(v) !== current) { approaches[apId] ??= { dcs: {} }; approaches[apId].dcs[tier] = Number(v); }
    }
    if (!Object.keys(approaches).length) return;
    return this.send({ type: "editRunAction", actionId, patch: { approaches } });
  }

  async revealFor(actionId) {
    const run = this.run;
    const a = findAction(run.def, actionId);
    const keys = [{ value: `action:${a.id}`, label: `${t("GM.TheAction")}: ${a.name}` }];
    for (const ap of a.approaches) {
      if (ap.hidden) keys.push({ value: `approach:${a.id}:${ap.id}`, label: describeKey(run, `approach:${a.id}:${ap.id}`, labels()) });
      for (const r of previewBands(run.def, a, ap).rows.filter(x => x.min !== null)) keys.push({ value: `dc:${a.id}:${ap.id}:${r.key}`, label: describeKey(run, `dc:${a.id}:${ap.id}:${r.key}`, labels()) });
    }
    const key = await chooseOne(t("GM.Reveal"), t("GM.WhatToReveal"), keys);
    if (!key) return;
    const to = await chooseMany(t("GM.Reveal"), t("GM.RevealTo"), [{ value: "party", label: t("Board.Party") }, ...run.order.map(p => ({ value: p, label: this.name(p) }))]);
    if (!to?.length) return;
    return this.send({ type: "reveal", key, to: to.includes("party") ? "party" : to });
  }

  async rosterMenu(pid) {
    const choice = await chooseOne(this.name(pid), t("GM.RosterHint"), [
      { value: "reset", label: t("GM.ResetRound") },
      { value: "pass", label: t("GM.RecordPass") },
      { value: "down", label: t("GM.Down") },
      { value: "recover", label: t("GM.Recover") },
      { value: "absent", label: t("GM.Absent") },
      { value: "toggleMain", label: t("GM.ToggleMain") },
      { value: "toggleAid", label: t("GM.ToggleAid") },
      { value: "ineligible", label: t("GM.ToggleEligible") }
    ]);
    if (!choice) return;
    const p = this.run.participants[pid];
    const reason = (await promptText(this.name(pid), t("GM.Reason"))) ?? "";
    switch (choice) {
      case "reset": return this.send({ type: "resetParticipantRound", pid, reason });
      case "pass": return this.send({ type: "gmRecordPass", pid, reason });
      case "down": return this.send({ type: "setParticipant", pid, condition: "down", reason });
      case "absent": return this.send({ type: "setParticipant", pid, condition: "absent", reason });
      case "recover": {
        const main = await confirmBox(this.name(pid), `<p>${h(t("GM.RecoverKeepsAction"))}</p>`);
        return this.send({ type: "setParticipant", pid, condition: "active", main: !!main, reason });
      }
      case "toggleMain": return this.send({ type: "gmSetAllowance", pid, key: this.run.phase === "preparation" ? "prep" : "main", value: !(this.run.phase === "preparation" ? p.allow.prep : p.allow.main), reason });
      case "toggleAid": return this.send({ type: "gmSetAllowance", pid, key: this.run.phase === "preparation" ? "prepAid" : "aid", value: !(this.run.phase === "preparation" ? p.allow.prepAid : p.allow.aid), reason });
      case "ineligible": return this.send({ type: "setParticipant", pid, eligible: !p.eligible, reason });
    }
  }

  async previewClose() {
    const p = await this.send({ type: "previewRoundClose" });
    if (!p?.ok) return;
    const r = p.result;
    if (r.error) return ui.notifications.warn(r.error.message);
    if (r.blocked) return showHTML(t("GM.Blocked"), `<p>${h(t("GM.BlockedText"))}</p><ul>${r.blockers.map(b => `<li><strong>${h(b.name)}</strong>: ${h(b.reason)}</li>`).join("")}</ul>`);
    const run = this.run;
    const html = `<h4>${h(t("GM.WillHappen"))}</h4><ol>${r.due.map(x => `<li>${h(x.name)} — ${h(t(`Due.${x.kind}`))}${x.visibility === "gm" ? " 🔒" : ""}</li>`).join("") || `<li>${h(t("GM.NothingDue"))}</li>`}</ol>
      ${r.summary.newOccurrences.length ? `<h4>${h(t("GM.NewConsequences"))}</h4><ul>${r.summary.newOccurrences.map(o => `<li>${h(o.name)} (${h(o.status)})${o.visibility === "gm" ? " 🔒" : ""}</li>`).join("")}</ul>` : ""}
      ${r.summary.expired.length ? `<p>${h(t("GM.WillExpire"))}: ${r.summary.expired.map(id => h(findAction(run.def, id)?.name)).join(", ")}</p>` : ""}
      ${r.cycles?.length ? `<p class="warn">${h(t("GM.CycleWarn"))}</p>` : ""}
      <p><strong>${h(r.ending ? t("GM.EndsWith", { name: run.def.endings.find(e => e.id === r.ending)?.name }) : r.choose ? t("GM.TieChoose") : t("GM.NextRound", { round: r.nextRound }))}</strong></p>
      ${Object.keys(r.summary.tracks).length ? `<p class="sc-muted">${Object.entries(r.summary.tracks).map(([k, val]) => `${h(run.def.tracks.find(x => x.id === k)?.name ?? k)}: ${val}`).join(", ")}</p>` : ""}`;
    if (await confirmBox(t("GM.ConfirmClose"), `<div class="skill-challenges sc-dialog">${html}</div>`)) {
      return this.send({ type: "closeRound", previewSeq: r.previewSeq });
    }
  }

  async fallback(fallbackId) {
    const p = await this.send({ type: "previewFallback", fallbackId });
    if (!p?.ok) return;
    const r = p.result;
    if (r.error) return ui.notifications.warn(r.error.message);
    const f = this.run.def.fallbacks.find(x => x.id === fallbackId);
    const html = `<p>${h(f.gmText ?? "")}</p><p><strong>${h(t("GM.Cost"))}:</strong> ${h(f.cost?.label ?? "—")}</p>
      <p>${h(t("GM.Resolves"))}: ${r.resolved.map(id => h(findAction(this.run.def, id)?.name)).join(", ") || "—"}</p>
      <p>${h(t("GM.ThenAtClose"))}: ${(r.roundClose?.due ?? []).map(x => h(x.name)).join(", ") || "—"}</p>`;
    if (await confirmBox(f.name, `<div class="skill-challenges sc-dialog">${html}</div>`)) {
      return this.send({ type: "applyFallback", fallbackId, previewSeq: r.previewSeq });
    }
  }

  async endEarly() {
    const p = await this.send({ type: "previewEndEarly" });
    if (!p?.ok) return;
    const r = p.result;
    const ending = await chooseOne(t("GM.EndEarly"), t("GM.WhichEnding"), (r.endings.length ? r.endings : this.run.def.endings).map(e => ({ value: e.id, label: e.name })));
    if (!ending) return;
    const fire = await chooseMany(t("GM.EndEarly"), t("GM.WhichPenalties"), r.penalties.map(x => ({ value: x.actionId, label: `${x.name}${x.text ? ` — ${x.text}` : ""}` })));
    if (fire === null) return;
    return this.send({ type: "endEarly", endingId: ending, fire });
  }

  async confirmOccurrence(occId) {
    const prep = await this.send({ type: "prepareApplication", occurrenceId: occId });
    if (!prep?.ok) return;
    const plan = prep.result;
    const rows = plan.deliveries.map(dl => `<label class="sc-checkbox"><input type="checkbox" name="dl" value="${h(dl.id)}" ${dl.status === "planned" ? "checked" : "disabled"}> ${h(dl.label)} ${badge(dl.status)}</label>`).join("");
    const saves = Object.entries(plan.saves).map(([p, s]) => `${h(this.name(p))}: ${s.total ?? "—"} ${s.success === true ? "✔" : s.success === false ? "✘" : ""}`).join(" · ");
    const html = `<p><strong>${h(plan.name)}</strong></p>${saves ? `<p>${h(t("GM.Saves"))}: ${saves}</p>` : ""}${plan.damageRoll ? `<p>${h(t("GM.DamageRoll"))}: ${plan.damageRoll.shared ?? Object.entries(plan.damageRoll.per ?? {}).map(([p, v]) => `${this.name(p)} ${v}`).join(", ")}${plan.damageRoll.skipped ? ` (${h(plan.damageRoll.skipped)})` : ""}</p>` : ""}
      <div>${rows}</div><p class="sc-muted">${h(t("GM.ApplyNote"))}</p>`;
    const picked = await foundry.applications.api.DialogV2.prompt({
      window: { title: t("GM.ReviewApply") },
      content: `<div class="skill-challenges sc-dialog">${html}</div>`,
      ok: { label: t("GM.Apply"), callback: (ev, button) => [...button.form.querySelectorAll('input[name="dl"]:checked')].map(i => i.value) }
    }).catch(() => null);
    if (!picked?.length) return;
    return this.send({ type: "confirmApplication", occurrenceId: occId, deliveries: picked });
  }

  async reconcileOccurrence(occId) {
    const o = this.run.occurrences[occId];
    for (const dl of Object.values(o.deliveries).filter(x => ["applying", "uncertain", "failed"].includes(x.status))) {
      const choice = await chooseOne(t("GM.Reconcile"), `${dl.label}: ${dl.detail?.reconciled ?? dl.detail?.reason ?? dl.status}`, [
        { value: "applied", label: t("GM.ReconApplied") }, { value: "retry", label: t("GM.ReconRetry") }, { value: "skip", label: t("GM.ReconSkip") }
      ]);
      if (!choice) continue;
      await this.send({ type: "reconcileDelivery", occurrenceId: occId, deliveryId: dl.id, resolution: choice, note: "GM reconciled" });
    }
  }
}
