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
    return `<div class="sc-gm-grid">
      <div class="sc-col sc-scroll">
        ${this.headerHTML(run, v)}
        ${this.queueHTML(run, v)}
        ${this.blockersHTML(run, v)}
        ${this.checksHTML(run)}
        ${this.actionsHTML(run, v)}
      </div>
      <div class="sc-col sc-side sc-scroll">
        ${this.partyHTML(run, v)}
        ${this.dicePanel(run)}
        ${this.quickAddHTML(run)}
        ${this.consequencesHTML(run)}
        ${run.status === "resolved" ? this.recapPanel(run) : ""}
        ${this.logHTML(run)}
      </div>
    </div>`;
  }

  headerHTML(run, v) {
    const phase = run.phase === "preparation" ? t("Phase.Preparation") : run.phase === "resolution" ? t("Phase.Resolution") : run.phase === "consequences" ? t("Phase.Consequences") : run.status === "prepared" ? t("Phase.NotStarted") : t("Phase.Round", { round: run.round, of: run.def.rounds.openEnded ? "∞" : run.def.rounds.count });
    const b = [];
    if (run.status === "prepared") b.push(btn("start", t("GM.Start"), {}, { cls: "primary" }));
    if (run.status === "active" && run.phase === "preparation") b.push(btn("beginRounds", t("GM.BeginRounds"), {}, { cls: "primary" }));
    if (run.status === "active" && run.phase === "actions") b.push(btn("openConsequences", t("GM.OpenConsequences")));
    if (run.status === "active" && run.phase === "consequences") b.push(btn("returnToActions", t("GM.ReturnToActions")));
    if (run.status === "active" && ["actions", "consequences"].includes(run.phase)) b.push(btn("previewClose", t("GM.PreviewClose"), {}, { cls: "primary", title: t("GM.PreviewCloseHint") }));
    if (run.status === "active") b.push(btn("pause", t("GM.Pause")));
    if (run.status === "paused") b.push(btn("resume", t("GM.Resume"), {}, { cls: "primary" }));
    if (["active", "paused"].includes(run.status)) b.push(btn("endEarly", t("GM.EndEarly")));
    b.push(btn("partyRest", t("GM.PartyRest"), {}, { title: t("GM.PartyRestHint") }));
    b.push(btn("undo", t("GM.Undo"), {}, { disabled: !run.undo?.length }));
    b.push(btn("actAs", t("GM.ActAs"), {}, { title: t("GM.ActAsHint"), disabled: run.status === "prepared" }));
    b.push(btn("playerView", t("GM.PlayerView")));
    b.push(btn("pending", t("GM.Pending")));
    b.push(btn("combatMode", run.combat.mode === "pause" ? t("GM.CombatPause") : t("GM.CombatAlongside"), {}, { title: t("GM.CombatModeHint") }));
    if (run.status === "resolved") b.push(btn("archive", t("GM.Archive")));
    return `<section class="sc-head"><h2>${h(run.name)}</h2><div class="sc-phase">${h(phase)} · ${badge(t(`Status.${run.status}`))} · ${h(t("GM.StillToAct", { n: v.stillToAct }))}</div>
      <div class="sc-toolbar">${b.join(" ")}</div>
      ${run.ending ? `<div class="sc-ending"><strong>${h(run.ending.name)}</strong> — ${h(run.ending.playerText)}</div>` : ""}</section>`;
  }

  queueHTML(run, v) {
    if (!v.pendingGM.length) return `<section class="sc-queue"><h3>${h(t("GM.Queue"))}</h3><p class="sc-muted">${h(t("GM.QueueEmpty"))}</p></section>`;
    const items = v.pendingGM.map(q => {
      switch (q.kind) {
        case "contest": {
          const c = run.checks[q.checkId];
          return `<li>${badge(t("GM.Contest"), "warn")} ${h(findAction(run.def, c.actionId)?.name)}: ${h(this.name(c.pid))} ${btn("contestWin", t("GM.ChooseLead"), { check: c.id })} ${btn("releaseClaim", t("GM.Release"), { check: c.id })}</li>`;
        }
        case "held": return `<li>${badge(t("GM.Held"), "info")} ${h(this.name(q.pid))} ${btn("finalizeFor", t("Board.Finalize"), { check: q.checkId })}</li>`;
        case "poolConflict": return `<li>${badge(t("GM.PoolConflict"), "warn")} ${q.checks.map(cid => btn("allocate", t("GM.GiveDieTo", { name: this.name(run.checks[cid].pid) }), { check: cid })).join(" ")}</li>`;
        case "proposal": {
          const p = run.proposals[q.proposalId];
          const act = p.actionId ? findAction(run.def, p.actionId)?.name : "";
          const ap = p.approach ? `${p.approach.kind}:${p.approach.key}` : "";
          return `<li class="sc-proposal">${badge(t(`Proposal.${p.kind === "newAction" ? "NewAction" : p.kind === "resource" ? "Resource" : p.kind === "retry" ? "Retry" : "Approach"}`), "info")} <strong>${h(this.name(p.pid))}</strong>${act ? ` → ${h(act)}` : ""} ${ap ? `(${h(ap)})` : ""} ${p.resource ? `[${h(p.resource)}]` : ""}: “${h(p.text)}” ${p.matchesHidden ? badge(t("GM.MatchesHidden", { id: p.matchesHidden }), "warn") : ""}
            <div class="sc-row">${btn("ruleApproach", t("GM.AcceptApproach"), { p: p.id })} ${btn("ruleNewAction", t("GM.AsNewAction"), { p: p.id })} ${btn("ruleRetry", t("GM.AsRetry"), { p: p.id })} ${btn("ruleAuto", t("GM.AutoSuccess"), { p: p.id })} ${btn("ruleDecline", t("GM.Decline"), { p: p.id })}</div></li>`;
        }
        case "partyCost": { const c = run.costs[q.costId]; return `<li>${badge(t("GM.PartyCost"), "warn")} ${h(c.label)} ${btn("costGM", t("GM.PartyConsents"), { cost: c.id, accept: 1 })} ${btn("costGM", t("GM.PartyDeclines"), { cost: c.id, accept: 0 })}</li>`; }
        case "unmetCost": { const c = run.costs[q.costId]; return `<li>${badge(t("GM.UnmetCost"), "warn")} ${h(c.label)}: ${h(c.unmetReason ?? "")}</li>`; }
        case "confirm": { const o = run.occurrences[q.occurrenceId]; return `<li>${badge(t("GM.Confirm"), "warn")} ${h(o.name)} ${btn("confirmOcc", t("GM.ReviewApply"), { occ: o.id }, { cls: "primary" })}</li>`; }
        case "saves": { const o = run.occurrences[q.occurrenceId]; return `<li>${badge(t("GM.SavesPending"), "info")} ${h(o.name)}: ${q.pending.map(p => `${h(this.name(p))} ${btn("gmSave", t("GM.RollFor"), { occ: o.id, pid: p })} ${btn("gmSaveManual", t("GM.EnterTotal"), { occ: o.id, pid: p })}`).join(" · ")}</li>`; }
        case "unmetLoss": { const o = run.occurrences[q.occurrenceId]; return `<li>${badge(t("GM.UnmetLoss"), "warn")} ${h(o.name)} ${btn("waive", t("GM.Waive"), { occ: o.id })}</li>`; }
        case "reconcile": { const o = run.occurrences[q.occurrenceId]; return `<li>${badge(t("GM.Reconcile"), "warn")} ${h(o.name)} ${btn("reconcileOcc", t("GM.ReviewApply"), { occ: o.id })}</li>`; }
        case "groupAdjudication": return `<li>${badge(t("GM.GroupNeedsYou"), "warn")} ${["failure", "partial", "success"].map(k => btn("adjudicate", tierLabel(run.def, k), { group: q.groupId, tier: k })).join(" ")}</li>`;
        case "chooseEnding": return `<li>${badge(t("GM.ChooseEnding"), "warn")} ${q.candidates.map(id => btn("chooseEnding", run.def.endings.find(e => e.id === id)?.name ?? id, { ending: id }, { cls: "primary" })).join(" ")}</li>`;
        case "cycle": return `<li>${badge(t("GM.Cycle"), "warn")} ${h(q.cycles.map(c => c.chain.join(" → ")).join("; "))} ${btn("clearCycle", t("GM.Acknowledge"))}</li>`;
        case "reminder": return `<li>${badge(t("GM.Reminder"), "info")} ${h(q.challenge)}: ${h(q.adjustment)} ${btn("handleReminder", t("GM.MarkHandled"), { reminder: q.reminderId })}</li>`;
        default: return "";
      }
    }).join("");
    return `<section class="sc-queue"><h3>${h(t("GM.Queue"))}</h3><ul>${items}</ul></section>`;
  }

  blockersHTML(run, v) {
    if (!v.blockers.length) return "";
    return `<section class="sc-blockers"><h3>${h(t("GM.Blocked"))}</h3>${v.blockers.map(b => `<div><strong>${h(b.name)}</strong>: ${h(b.reason)}<br>${h(t("GM.WithActions"))}: ${b.withActions.map(x => h(x.name)).join(", ") || "—"}</div>`).join("")}
      <div class="sc-row">${v.rulings.fallbacks.map(f => btn("fallback", f.name, { fallback: f.id })).join(" ")}
      ${v.blockers.map(b => btn("narrative", t("GM.SettleNarrative", { name: b.name }), { "action-id": b.actionId })).join(" ")}
      ${v.rulings.failureEndings.map(e => btn("failureEnding", t("GM.UseEnding", { name: e.name }), { ending: e.id })).join(" ")}</div></section>`;
  }

  checksHTML(run) {
    const open = Object.values(run.checks).filter(c => ["declared", "contested", "frozen", "rolled", "held"].includes(c.status) && c.type !== "save");
    if (!open.length) return "";
    const awards = run.awards.filter(a => a.status === "active" && a.kind === "bane");
    return `<section class="sc-checks"><h3>${h(t("GM.OpenChecks"))}</h3>${open.map(c => {
      const a = findAction(run.def, c.actionId);
      const ap = a?.approaches.find(x => x.id === c.approachId);
      const L = labels();
      const apl = ap ? (ap.kind === "skill" ? L.skills[ap.key] : ap.kind === "tool" ? L.tools[ap.key] : L.abilities[ap.key]) : "";
      const bands = ap ? previewBands(run.def, a, ap).rows.map(r => `${r.label}: ${r.range}`).join(" · ") : "";
      return `<div class="sc-check"><strong>${h(this.name(c.pid))}</strong> → ${h(a?.name)} (${h(apl)}, ${h(ABIL[c.ability] ?? "")}) ${badge(c.status)} ${c.visibility !== "public" ? badge(c.visibility, "warn") : ""} ${c.via ? `<em>${h(c.via)}</em>` : ""}
        <div class="sc-muted">${h(bands)}</div>
        <div>${c.aid.filter(x => x.status === "reserved").map(x => `${h(this.name(x.pid))} ${h(x.kind)} ${btn("veto", t("GM.Veto"), { check: c.id, pid: x.pid })}`).join(" · ")}</div>
        <div class="sc-row">${awards.length && ["declared", "contested"].includes(c.status) ? `<select name="bane-${h(c.id)}">${awards.map(w => opt(w.id, `${w.owner === "gm" ? t("GM.GMPool") : this.name(w.owner)} (${w.count - w.spent})`)).join("")}</select> ${btn("bane", t("GM.AddBane"), { check: c.id })}` : ""}
          ${c.status === "declared" ? btn("rollFor", t("GM.RollFor"), { check: c.id }) : ""}
          ${["declared", "frozen"].includes(c.status) ? btn("manualResult", t("GM.EnterTotal"), { check: c.id }, { title: t("GM.ManualHint") }) : ""}
          ${["declared", "frozen"].includes(c.status) ? btn("chatResult", t("GM.AttachChat"), { check: c.id }) : ""}
          ${!c.result ? btn("releaseClaim", t("GM.Release"), { check: c.id }) : ""}
          ${c.status === "held" ? btn("finalizeFor", t("Board.Finalize"), { check: c.id }) : ""}</div></div>`;
    }).join("")}</section>`;
  }

  actionsHTML(run, v) {
    const rows = allActions(run.def).map(a => {
      const st = run.actions[a.id];
      const av = v.availability[a.id];
      const attempts = st.attempts.map(x => `${h(this.name(x.pid))} R${x.round}: ${x.total ?? "—"} ${h(tierLabel(run.def, x.tier))}${x.adjudicated ? " (GM)" : ""}`).join("; ");
      const completed = Object.values(run.checks).filter(c => c.actionId === a.id && c.status === "complete");
      return `<tr class="${av.ok ? "" : "closed"}"><td><strong>${h(a.name)}</strong>${a.hidden ? ` ${badge(t("GM.Hidden"), "warn")}` : ""}<div class="sc-muted">${h(t(`Category.${a.category}`))}${a.required ? ` · ${t("GM.Required")}` : ""}${a.category === "obstacle" && !a.passable ? ` · ${t("GM.Impassable")}` : ""}${a.deadline ? ` · ${t("Board.Deadline", { round: a.deadline })}` : ""}</div></td>
        <td>${st.resolved ? badge(t("Action.Resolved"), "ok") : st.expired ? badge(t("Action.Expired"), "muted") : av.ok ? badge(t("Action.Open"), "info") : h(av.reason)}${a.stages > 1 ? ` ${st.stage}/${a.stages}` : ""}</td>
        <td class="sc-muted">${attempts}</td>
        <td>${btn("editDC", t("GM.EditDC"), { "action-id": a.id })} ${btn("revealAction", t("GM.Reveal"), { "action-id": a.id })} ${a.group && av.ok ? btn("startGroup", t("GM.StartGroup"), { "action-id": a.id }) : ""} ${!st.resolved ? btn("settle", t("GM.Settle"), { "action-id": a.id }) : ""} ${completed.map(c => btn("correct", t("GM.Correct", { name: this.name(c.pid) }), { check: c.id })).join(" ")}</td></tr>`;
    }).join("");
    return `<section class="sc-actions-table"><h3>${h(t("GM.Actions"))}</h3><table><thead><tr><th>${h(t("GM.Action"))}</th><th>${h(t("GM.State"))}</th><th>${h(t("GM.Attempts"))}</th><th></th></tr></thead><tbody>${rows}</tbody></table>
      ${run.def.tracks.length ? `<div class="sc-tracks">${run.def.tracks.map(tr => `<span class="sc-track">${h(tr.name)}: <strong>${run.tracks[tr.id]}</strong>${tr.max != null ? `/${tr.max}` : ""}${tr.visibility === "gm" ? " (GM)" : ""}</span>`).join(" ")}</div>` : ""}
      <div class="sc-muted">${h(t("GM.Resources"))}: ${Object.entries(run.resources).map(([k, val]) => `${h(k)} ${val}`).join(", ")} · ${h(t("Board.Items"))}: ${run.items.filter(i => !i.lost).map(i => h(i.name)).join(", ") || "—"} · ${h(t("GM.Flags"))}: ${Object.entries(run.flags).map(([k, val]) => `${h(k)}=${h(val)}`).join(", ")}</div></section>`;
  }

  partyHTML(run, v) {
    return `<section class="sc-party"><h3>${h(t("GM.WhoCanAct"))}</h3><table>${v.who.map(p => `<tr><td>${h(p.name)}${p.condition !== "active" ? ` ${badge(t(`Condition.${p.condition}`), "warn")}` : ""}${!p.eligible ? ` ${badge(t("GM.Ineligible"), "warn")}` : ""}</td>
      <td>${p.canAct ? "✔" : "✘"} ${h(t("GM.Main"))}</td><td>${p.canAid ? "✔" : "✘"} ${h(t("GM.AidShort"))}</td><td>${p.readiness === "passed" ? badge(t("Board.Passed"), "info") : p.readiness === "waiting" ? badge(t("Board.Waiting2"), "info") : ""}</td>
      <td>${btn("rosterMenu", "…", { pid: p.pid }, { title: t("GM.RosterHint") })}</td></tr>`).join("")}</table>
      <div class="sc-row">${btn("addParticipant", t("GM.AddSelected"), {}, { title: t("GM.AddSelectedHint") })} ${btn("associate", t("GM.AssociateToken"), {}, { title: t("GM.AssociateHint") })}</div></section>`;
  }

  dicePanel(run) {
    const active = run.awards.filter(a => a.status === "active");
    return `<section class="sc-dice"><h3>${h(t("GM.Dice"))}</h3>
      <ul>${active.map(a => `<li>${h(a.kind)} × ${a.count - a.spent} — ${h(a.owner === "party" ? t("Board.PartyPool") : a.owner === "gm" ? t("GM.GMPool") : this.name(a.owner))}${a.carryForward ? ` (${t("GM.Carry")})` : ""} <span class="sc-muted">${h(a.source)}</span></li>`).join("") || `<li class="sc-muted">—</li>`}</ul>
      <div class="sc-row"><select name="g-kind">${opt("benefit", t("Board.Benefit"))}${opt("bane", t("GM.Bane"))}${opt("advantage", t("Board.Advantage"))}</select>
      <select name="g-owner">${opt("party", t("Board.PartyPool"))}${opt("gm", t("GM.GMPool"))}${run.order.map(p => opt(p, this.name(p))).join("")}</select>
      <input type="number" name="g-count" value="1" min="1" style="width:3em"> <label class="sc-check-inline"><input type="checkbox" name="g-carry"> ${h(t("GM.Carry"))}</label> ${btn("grant", t("GM.Grant"))}</div></section>`;
  }

  quickAddHTML(run) {
    const L = labels();
    const aps = [...Object.entries(L.skills).map(([k, l]) => opt(`skill:${k}`, l)), ...Object.entries(L.tools).map(([k, l]) => opt(`tool:${k}`, l)), ...Object.entries(L.abilities).map(([k, l]) => opt(`ability:${k}`, l))].join("");
    return `<section class="sc-quick"><details><summary>${h(t("GM.QuickAdd"))}</summary>
      <div class="sc-row"><input type="text" name="q-name" placeholder="${h(t("GM.Name"))}"> <select name="q-type">${["obstacle", "threat", "boon", "preparation", "consequence"].map(k => opt(k, t(`Category.${k}`))).join("")}</select></div>
      <div class="sc-row"><select name="q-ap">${aps}</select> <input type="number" name="q-partial" placeholder="${h(t("GM.PartialDC"))} ${run.def.defaults.dcs.partial}" style="width:7em"> <input type="number" name="q-success" placeholder="${h(t("GM.SuccessDC"))} ${run.def.defaults.dcs.success}" style="width:7em"></div>
      <div class="sc-row"><input type="text" name="q-effects" placeholder="${h(t("GM.EffectsPhrase"))}"> <label class="sc-check-inline"><input type="checkbox" name="q-hidden"> ${h(t("GM.Hidden"))}</label></div>
      <div class="sc-row"><select name="q-scope">${opt("run", t("GM.ScopeRun"))}${opt("attempt", t("GM.ScopeAttempt"))}</select> ${btn("quickAdd", t("GM.Add"), {}, { cls: "primary" })}</div>
      <p class="sc-muted">${h(t("GM.QuickAddHint"))}</p></details></section>`;
  }

  consequencesHTML(run) {
    const list = Object.values(run.occurrences);
    if (!list.length) return "";
    return `<section class="sc-occ"><h3>${h(t("GM.Consequences"))}</h3><ul>${list.map(o => `<li>${h(o.name)} ${badge(o.status)} ${o.visibility !== "public" ? badge(o.visibility, "warn") : ""} <span class="sc-muted">${h(o.targets.map(x => x.name).join(", "))}${o.encounter ? ` · ${h(o.encounter)}` : ""}</span>
      ${o.status === "awaiting-confirmation" || o.status === "partially-applied" ? btn("confirmOcc", t("GM.ReviewApply"), { occ: o.id }) : ""} ${o.status === "pending" ? btn("pending", t("GM.Bind")) : ""} ${!["applied", "waived", "expired"].includes(o.status) ? btn("waive", t("GM.Waive"), { occ: o.id }) : ""} ${o.visibility !== "public" ? btn("revealOcc", t("GM.Reveal"), { occ: o.id }) : ""}</li>`).join("")}</ul></section>`;
  }

  recapPanel(run) {
    const r = recaps(run);
    return `<section class="sc-recap"><h3>${h(t("GM.Recap"))}</h3>
      <label>${h(t("GM.PlayerRecap"))}<textarea name="recap-player" rows="8">${h(r.player)}</textarea></label>
      <div class="sc-row">${btn("recapChat", t("GM.PostChat"))} ${btn("recapJournal", t("GM.PostJournal"))}</div>
      <label>${h(t("GM.GMReport"))}<textarea name="recap-gm" rows="8">${h(r.gm)}</textarea></label>
      <div class="sc-row">${btn("gmDownload", t("GM.Download"))} ${btn("gmJournal", t("GM.GMJournal"), {}, { title: t("GM.GMJournalHint") })} ${btn("exportRun", t("GM.ExportRun"))}</div></section>`;
  }

  logHTML(run) {
    return `<section class="sc-log"><details><summary>${h(t("Board.Log"))}</summary><ul>${run.log.slice(-80).reverse().map(e => `<li>${e.gmOnly ? "🔒 " : ""}R${e.round} ${h(e.type)} <span class="sc-muted">${h(JSON.stringify(e.data).slice(0, 140))}</span></li>`).join("")}</ul></details></section>`;
  }

  /* ------------------------------------------------------------ */

  async onAction(action, el) {
    const run = this.run;
    const d = el.dataset;
    switch (action) {
      case "start": return this.send({ type: "start" });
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
        // one dialog: scope, who learns it, and (for a new approach) its DCs
        const p = run.proposals[d.p];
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
