/**
 * Player board. Renders only the projection this user received for each of their PCs. The GM's "player view"
 * preview renders the very same projection with this class (read-only).
 */
import { ScApp, h, btn, badge, opt, promptText, chooseMany, chooseOne, showHTML } from "./base.js";
import { MODULE_ID, t } from "../foundry/constants.js";
import { client } from "../foundry/client.js";
import { candidateChatRolls } from "../foundry/rolls.js";
import { labels } from "../foundry/adapter.js";

const ABIL = { str: "STR", dex: "DEX", con: "CON", int: "INT", wis: "WIS", cha: "CHA" };

export class PlayerBoard extends ScApp {
  static DEFAULT_OPTIONS = {
    classes: ["skill-challenges", "sc-app", "sc-player"],
    window: { title: "SKILLCHALLENGES.Board.Player", icon: "fa-solid fa-mountain-sun", resizable: true },
    position: { width: 640, height: 760 }
  };

  static boards = new Map();

  static open(runId, { pid = null } = {}) {
    let app = PlayerBoard.boards.get(runId);
    if (!app) {
      app = new PlayerBoard({ runId, pid });
      PlayerBoard.boards.set(runId, app);
    } else if (pid) app.pid = pid;
    app.render({ force: true });
    client.refresh(runId).catch(() => {});
    return app;
  }

  constructor({ runId, pid = null, preview = null } = {}) {
    super({ id: `sc-player-board-${preview ? "preview" : runId}` });
    this.runId = runId;
    this.pid = pid;
    this.preview = preview; // { pcs: {pid: view} } from the GM preview
    if (!preview) this._hook = Hooks.on(`${MODULE_ID}.view`, id => { if (id === this.runId && this.rendered) this.onView(); });
  }

  /** New view: re-render, and cue the player if something new needs them (a roll, a save, a cost). */
  onView() {
    const v = this.view;
    const keys = PlayerBoard.needsMe(v);
    const seen = PlayerBoard.seen.get(`${this.runId}:${this.pid}`) ?? [];
    const fresh = keys.filter(k => !seen.includes(k));
    PlayerBoard.seen.set(`${this.runId}:${this.pid}`, keys);
    this._cueNow = fresh.length > 0;
    if (this._cueNow) PlayerBoard.cue(this);
    this.render();
  }

  /** Chime, bring the board forward and restore it if minimized. Respects the per-player "cues" setting. */
  static cue(app) {
    let on = true;
    try { on = game.settings.get(MODULE_ID, "cues") !== false; } catch { /* setting not registered in tests */ }
    if (!on) return;
    try { if (app.minimized) app.maximize(); app.bringToFront?.(); } catch { /* window not ready */ }
    try {
      const src = CONFIG.sounds?.notification;
      if (src) foundry.audio?.AudioHelper?.play({ src, volume: 0.5, autoplay: true, loop: false }, false);
    } catch { /* audio unavailable */ }
  }

  static seen = new Map();

  get title() {
    const v = this.view;
    return v ? `${v.name}${this.preview ? ` — ${game.i18n.localize("SKILLCHALLENGES.Board.Preview")}` : ""}` : game.i18n.localize("SKILLCHALLENGES.Board.Player");
  }

  _onClose(options) {
    super._onClose?.(options);
    if (this._hook) Hooks.off(`${MODULE_ID}.view`, this._hook);
    PlayerBoard.boards.delete(this.runId);
  }

  get pcs() {
    return this.preview?.pcs ?? client.views.get(this.runId)?.pcs ?? {};
  }

  get view() {
    const pcs = this.pcs;
    if (!this.pid || !pcs[this.pid]) this.pid = Object.keys(pcs)[0] ?? null;
    return this.pid ? pcs[this.pid] : null;
  }

  bind() {
    if (this._cueNow) setTimeout(() => { this._cueNow = false; }, 0);
    const box = this.element.querySelector(".sc-propose");
    if (!box) return;
    const kindSel = box.querySelector('[name="p-kind"]');
    const sync = () => box.querySelectorAll("[data-for]").forEach(el => { el.hidden = !el.dataset.for.split(" ").includes(kindSel.value); });
    kindSel.addEventListener("change", sync);
    sync();
    box.querySelector("details")?.addEventListener("toggle", ev => { this._proposeOpen = ev.target.open; });
  }

  async send(cmd) {
    if (this.preview) return ui.notifications.warn(game.i18n.localize("SKILLCHALLENGES.Board.PreviewOnly"));
    return client.send(this.runId, { pid: this.pid, ...cmd });
  }

  body() {
    const v = this.view;
    if (!v) return `<div class="sc-empty">${h(game.i18n.localize("SKILLCHALLENGES.Board.Waiting"))}</div>`;
    const pcs = Object.values(this.pcs);
    const switcher = pcs.length > 1 ? `<div class="sc-switch" role="tablist" aria-label="${h(t("Board.Perspective"))}">${pcs.map(p => `<button type="button" role="tab" aria-selected="${p.me.pid === v.me.pid}" class="sc-tab ${p.me.pid === v.me.pid ? "active" : ""}" data-action="perspective" data-pid="${h(p.me.pid)}">${h(p.me.name)}${PlayerBoard.needsMe(p).length && p.me.pid !== v.me.pid ? " •" : ""}</button>`).join("")}</div>` : "";
    const phase = v.phase === "preparation" ? t("Phase.Preparation") : v.phase === "resolution" ? t("Phase.Resolution") : v.phase === "consequences" ? t("Phase.Consequences") : v.phase === "prepared" ? t("Phase.NotStarted") : t("Phase.Round", { round: v.round, of: v.roundCount ?? "∞" });
    const banner = this.preview ? `<div class="sc-notice" role="note"><strong>${h(t("Board.PreviewBanner"))}</strong></div>` : "";
    return `<div class="sc-scroll">
      ${banner}
      <div class="sc-title"><h2>${h(phase)}</h2><span class="sc-sub">${h(v.name)}${v.status === "paused" ? ` · ${h(t("Status.Paused"))}` : ""}</span></div>
      ${v.phaseText ? `<p class="sc-sub">${h(v.phaseText)}</p>` : ""}
      ${switcher}
      ${v.blockedNotice ? `<p class="sc-notice">${h(v.blockedNotice)}</p>` : ""}
      ${v.ending ? this.endingHTML(v) : ""}
      ${this.heroHTML(v)}
      ${this.tilesHTML(v)}
      ${this.conditionsHTML(v)}
      ${this.timelineHTML(v)}
      ${this.othersChecksHTML(v)}
      ${this.actionsHTML(v)}
      ${this.knowledgeHTML(v)}
      ${this.proposalHTML(v)}
      ${this.partyHTML(v)}
      ${this.sceneHTML(v)}
      ${this.logHTML(v)}
    </div>`;
  }

  /** What this PC must do now, as keys; a new key is what triggers the player cue. */
  static needsMe(v) {
    if (!v || v.status !== "active") return [];
    const keys = [];
    for (const s of v.saves ?? []) keys.push(`save:${s.occurrenceId}`);
    for (const c of v.costs ?? []) keys.push(`cost:${c.id}`);
    for (const c of v.checks ?? []) if (c.mine && c.type !== "save" && ["declared", "held"].includes(c.status)) keys.push(`check:${c.id}:${c.status}${c.needsReconfirm ? ":re" : ""}`);
    return keys;
  }

  /** The one card at the top: the thing to do now, with the button to do it. */
  heroHTML(v) {
    const live = v.status === "active" && ["actions", "consequences", "preparation"].includes(v.phase);
    const urgent = PlayerBoard.needsMe(v).length > 0;
    const card = (eyebrow, title, body, { hot = urgent } = {}) => `<section class="sc-hero ${hot ? "urgent" : ""} ${hot && this._cueNow ? "cue" : ""}" aria-live="polite">
      <span class="sc-eyebrow ${hot ? "accent" : ""}">${h(eyebrow)}</span>${title ? `<div class="sc-hero-title">${h(title)}</div>` : ""}${body}</section>`;
    if (v.saves.length || v.costs.length) {
      const s = v.saves[0];
      const title = s ? t("Board.HeroSave", { ability: ABIL[s.ability] ?? s.ability, name: s.name }) : t("Board.HeroCost");
      return card(t("Board.YourTurn"), title, this.savesCostsHTML(v));
    }
    const mine = v.checks.filter(c => c.mine && c.type !== "save" && ["declared", "contested", "frozen", "rolled", "held"].includes(c.status));
    if (mine.length) {
      const c = mine[0];
      const title = c.status === "contested" ? t("Board.HeroContested", { action: c.actionName }) : c.status === "frozen" ? t("Board.HeroRolling", { action: c.actionName }) : c.status === "held" ? t("Board.HeroHeld") : t("Board.HeroRoll", { approach: c.approach ?? "", action: c.actionName });
      return card(c.status === "contested" || c.status === "frozen" ? t("Board.InProgress") : t("Board.YourTurn"), title, mine.map(x => this.checkPanel(v, x)).join(""), { hot: urgent || c.status === "contested" });
    }
    if (!live) {
      const msg = v.status === "prepared" ? t("Board.HeroNotStarted") : v.status === "paused" ? t("Board.HeroPaused") : v.status === "resolved" || v.status === "archived" ? t("Board.HeroOver") : t("Board.HeroWaitingGM");
      return card(t("Board.Status"), msg, "", { hot: false });
    }
    if (v.me.canAct && v.me.readiness !== "passed") {
      return card(t("Board.YourMove"), v.phase === "preparation" ? t("Board.HeroPrep") : t("Board.HeroChoose"), `<p class="sc-sub">${h(v.me.canAid ? t("Board.HeroChooseHint") : t("Board.HeroChooseHintNoAid"))}</p>
        <div class="sc-row">${btn("pass", t("Board.Pass"), {}, { title: t("Board.PassHint") })} ${btn("wait", t("Board.Wait"), {}, { title: t("Board.WaitHint") })}</div>`, { hot: false });
    }
    const helping = v.checks.some(c => !c.mine && c.aid?.some(a => a.pid === v.me.pid && a.status === "reserved"));
    const unpass = v.me.readiness === "passed" ? `<div class="sc-row">${btn("unpass", t("Board.Unpass"), {}, { title: t("Board.UnpassHint") })}</div>` : "";
    return card(t("Board.Status"), v.me.readiness === "passed" ? t("Board.HeroPassed") : helping ? t("Board.HeroAiding") : t("Board.HeroDone"), unpass, { hot: false });
  }

  tilesHTML(v) {
    const me = v.me;
    const dice = v.awards.map(a => (a.kind === "advantage" ? t("Board.Advantage") : `${a.remaining} ${t("Board.Benefit")}`)).join(", ");
    const tile = (label, value, cls) => `<div class="sc-tile"><span>${h(label)}</span><b class="${cls}" title="${h(value)}">${h(value)}</b></div>`;
    const cond = me.condition !== "active" ? t(`Condition.${me.condition}`) : null;
    const busy = v.checks.some(c => c.mine && c.type !== "save" && ["declared", "contested", "frozen", "rolled", "held"].includes(c.status));
    return `<div class="sc-tiles">
      ${tile(t("Board.Action"), cond ?? (busy ? t("Board.InUse") : me.canAct ? (me.readiness === "passed" ? t("Board.Passed") : t("Board.Ready")) : t("Board.Used")), cond || busy ? "todo" : me.canAct ? "ok" : "off")}
      ${tile(t("Board.Aid"), me.canAid ? t("Board.Ready") : t("Board.Used"), me.canAid ? "ok" : "off")}
      ${tile(t("Board.Dice"), dice || t("Board.None"), dice ? "todo" : "off")}
    </div>
    ${v.tracks.length || v.items.length ? `<div class="sc-row">${v.tracks.map(tr => `<span class="sc-chip">${h(tr.name)} <strong>${h(tr.value)}</strong>${tr.max != null ? ` / ${h(tr.max)}` : ""}</span>`).join("")}${v.items.map(i => `<span class="sc-chip">${h(i.name)}</span>`).join("")}</div>` : ""}`;
  }

  timelineHTML(v) {
    if (!v.timeline?.length || v.phase === "prepared") return "";
    return `<div class="sc-timeline" role="list" aria-label="${h(t("GM.Timeline"))}">${v.timeline.map(r => {
      const items = r.items.filter(i => i.deadline || r.current).slice(0, 4).map(i => `${h(i.name.length > 22 ? i.name.slice(0, 21) + "…" : i.name)}${i.resolved ? ` <span class="done">✓</span>` : i.deadline ? ` <span class="dl">◆</span>` : ""}`).join(" · ");
      return `<div role="listitem" class="sc-tl ${r.current ? "now" : r.past ? "past" : ""}" title="${h(r.items.map(i => i.name + (i.deadline ? " ◆" : "")).join("\n"))}"><b>${h(t("GM.RoundN", { round: r.round }))}${r.current ? ` · ${h(t("GM.Now"))}` : ""}</b><span>${items || "—"}</span></div>`;
    }).join("")}</div>`;
  }

  partyHTML(v) {
    const others = v.party.filter(p => p.pid !== v.me.pid);
    if (!others.length) return "";
    const status = p => (p.readiness === "passed" ? t("Board.Passed") : p.readiness === "waiting" ? t("Board.Waiting2") : p.canAct ? t("Board.CanAct") : p.canAid ? t("Board.CanAid") : t("Board.Acted"));
    return `<section class="sc-party"><h3>${h(t("Board.Party"))}</h3><div class="sc-party-strip">${others.map(p => `<div><span class="sc-avatar">${h(p.name.slice(0, 1).toUpperCase())}</span><div><strong>${h(p.name)}</strong><small>${h(status(p))}</small></div></div>`).join("")}</div></section>`;
  }

  sceneHTML(v) {
    return v.situation ? `<section class="sc-scene"><details><summary>${h(t("Board.Scene"))}</summary><div class="sc-card"><p class="sc-situation">${h(v.situation)}</p></div></details></section>` : "";
  }

  endingHTML(v) {
    return `<section class="sc-ending"><h3>${h(v.ending.name)}</h3><p>${h(v.ending.playerText)}</p>${v.ending.extras.map(x => `<p>${h(x)}</p>`).join("")}</section>`;
  }

  checkPanel(v, c) {
    const action = v.actions.find(a => a.id === c.actionId);
    const aps = action?.approaches ?? [];
    const ap = aps.find(a => a.id === c.approachId);
    const declared = ["declared", "contested"].includes(c.status);
    const notices = c.notices.map(n => `<p class="sc-notice">${h(n)}</p>`).join("");
    const aid = c.aid.length ? `<ul>${c.aid.map(a => `<li>${h(a.name)}: ${h(a.kind === "half" ? t("Board.HalfAid") : t("Board.FullAid"))}${a.face != null ? ` (d4 ${a.face} → +${a.contribution})` : ""}${a.status === "released" ? ` — ${h(a.releaseReason ?? t("Board.Released"))}` : ""}</li>`).join("")}</ul>` : `<p class="sc-muted">${h(t("Board.NoAidYet"))}</p>`;
    const benefits = v.awards.filter(a => a.kind === "benefit" && a.remaining > 0);
    const adv = v.awards.filter(a => a.kind === "advantage");
    const contested = c.status === "contested" ? `<p class="sc-notice">${h(t("Board.Contested", { names: (c.contestedWith ?? []).join(", ") }))}</p>` : "";
    return `<div class="sc-check" data-check="${h(c.id)}">
      <div class="sc-row"><strong>${h(c.actionName)}</strong> ${badge(t(`CheckStatus.${c.status}`))}</div>
      ${contested}${notices}
      ${declared ? `<div class="sc-row">
        <label>${h(t("Board.Approach"))} <select data-change="approach" data-check="${h(c.id)}">${aps.map(a => opt(a.id, a.label, a.id === c.approachId)).join("")}</select></label>
        <label>${h(t("Board.Ability"))} <select data-change="ability" data-check="${h(c.id)}">${(ap?.abilities ?? []).map(ab => opt(ab, ABIL[ab] ?? ab, ab === c.ability)).join("")}</select></label>
      </div>` : `<div class="sc-row">${h(c.approach ?? "")} (${h(ABIL[c.ability] ?? c.ability ?? "")})</div>`}
      ${ap?.dcs?.some(d => d.dc != null) ? `<div class="sc-dcs">${ap.dcs.filter(d => d.dc != null).map(d => `${h(d.label)} ${h(d.dc)}`).join(" · ")}</div>` : ""}
      <div class="sc-aid"><em>${h(t("Board.Aid"))}</em>${aid}</div>
      ${declared ? `<div class="sc-row">
        ${benefits.length ? `<select name="benefit-${h(c.id)}">${benefits.map(a => opt(a.id, `${t("Board.Benefit")} (${a.owner === "party" ? t("Board.PartyPool") : t("Board.Mine")}, ${a.remaining})`)).join("")}</select> <input type="number" name="count-${h(c.id)}" value="1" min="1" style="width:3em"> ${btn("benefit", t("Board.AddBenefit"), { check: c.id })}` : ""}
        ${adv.length ? `<label class="sc-check-inline"><input type="checkbox" data-change="advantage" data-check="${h(c.id)}" data-award="${h(adv[0].id)}" ${c.advantageElected ? "checked" : ""}> ${h(t("Board.UseAdvantage"))}</label>` : ""}
        <label class="sc-check-inline" title="${h(t("Board.HoldHint"))}"><input type="checkbox" data-change="hold" data-check="${h(c.id)}"> ${h(t("Board.Hold"))}</label>
      </div>
      ${c.benefits.length ? `<div class="sc-muted">${h(t("Board.Reserved"))}: ${c.benefits.map(b => `${b.count} × ${t("Board.Benefit")}${b.status === "held" ? ` (${t("Board.HeldForGM")})` : ""}`).join(", ")}</div>` : ""}
      ${c.banes.length ? `<div class="sc-muted">${h(t("Board.Banes"))}: ${c.banes.map(b => b.count).reduce((a, b) => a + b, 0)}</div>` : ""}
      <div class="sc-row sc-actions">
        ${c.needsReconfirm ? btn("reconfirm", t("Board.Reconfirm"), { check: c.id }, { cls: "primary" }) : btn("roll", t("Board.RollApproach", { approach: ap?.label ?? "" }), { check: c.id }, { cls: "primary big", disabled: c.status === "contested" })}
        ${btn("invite", t("Board.Invite"), { check: c.id }, { cls: "ghost", title: t("Board.InviteHint") })}
        ${btn("attach", t("Board.Attach"), { check: c.id }, { cls: "ghost", title: t("Board.AttachHint") })}
        ${btn("cancel", t("Board.Cancel"), { check: c.id }, { cls: "ghost" })}
      </div>` : ""}
      ${c.held ? `<div class="sc-row">${h(t("Board.HeldText"))} ${btn("reroll", t("Board.NativeReroll"), { check: c.id })} ${btn("finalize", t("Board.Finalize"), { check: c.id }, { cls: "primary" })}</div>` : ""}
      ${c.status === "frozen" ? `<p class="sc-muted">${h(t("Board.Rolling"))}</p>` : ""}
    </div>`;
  }

  conditionsHTML(v) {
    const list = v.conditions ?? [];
    if (!list.length) return "";
    const rows = list.map(c => `<div class="sc-cond-row ${c.value ? "on" : ""}"><span class="sc-cond-name">${h(c.mine ? c.label : `${c.name} · ${c.label}`)}</span><strong>${c.value}${c.max != null ? `/${c.max}` : ""}</strong>${c.text ? `<span class="sc-sub">${h(c.text)}</span>` : ""}</div>`).join("");
    return `<section class="sc-conditions"><h3>${h(t("Board.Conditions"))}</h3>${rows}</section>`;
  }

  savesCostsHTML(v) {
    const saves = v.saves.map(s => `<div class="sc-stack"><span class="sc-sub">${h(s.name)} · ${h(ABIL[s.ability])} ${h(t("Board.Save"))} DC ${h(s.dc)}${s.text ? ` — ${h(s.text)}` : ""}</span>
      ${(s.used?.length || s.bonuses?.length) ? `<div class="sc-row sc-save-bonus">${(s.used ?? []).map(n => `<span class="sc-chip on">✓ ${h(n)} +d4</span>`).join(" ")} ${(s.bonuses ?? []).map(b => btn("saveBonus", `+ ${b.name} d4`, { check: s.checkId, award: b.awardId }, { cls: "ghost", title: t("Board.SaveBonusHint") })).join(" ")}</div>` : ""}
      <div class="sc-row">${btn("rollSave", t("Board.RollSaveAbility", { ability: ABIL[s.ability] ?? s.ability }), { occ: s.occurrenceId }, { cls: "primary big" })}</div></div>`).join("");
    const costs = v.costs.map(c => `<div class="sc-stack"><span>${h(c.text)}</span><div class="sc-row">${btn("cost", t("Board.Accept"), { cost: c.id, accept: 1 }, { cls: "primary" })} ${btn("cost", t("Board.Decline"), { cost: c.id, accept: 0 })}</div></div>`).join("");
    return saves + costs;
  }

  othersChecksHTML(v) {
    const others = v.checks.filter(c => !c.mine && c.type !== "save" && ["declared", "contested"].includes(c.status));
    if (!others.length) return "";
    return `<section class="sc-others"><h3>${h(t("Board.HelpFriend"))}</h3>${others.map(c => {
      const action = v.actions.find(a => a.id === c.actionId);
      const helping = c.aid.find(a => a.pid === v.me.pid && a.status === "reserved");
      const options = (action?.approaches ?? []).map(ap => opt(ap.id, `${ap.label}${ap.proficiency >= 1 ? ` (${t("Board.Proficient")})` : ap.proficiency >= 0.5 ? ` (${t("Board.HalfProf")})` : ""}`)).join("");
      const aiders = c.aid.filter(a => a.status === "reserved").map(a => `${h(a.name)} ${h(a.kind === "half" ? t("Board.HalfAid") : t("Board.FullAid"))}`).join(", ");
      return `<div class="sc-check ${!helping && v.me.canAid ? "accent" : ""}"><div class="sc-card-head"><span class="sc-card-title">${h(c.leadName)} · ${h(c.actionName)}</span>${badge(c.approach ?? "")}</div>
        ${c.via ? `<div><em>${h(c.via)}</em></div>` : ""}${aiders ? `<div class="sc-muted">${aiders}</div>` : ""}
        <div class="sc-row">${helping ? btn("withdrawAid", t("Board.WithdrawAid"), { check: c.id }) : (v.me.canAid ? `<select name="aid-${h(c.id)}" aria-label="${h(t("Board.AidWith"))}">${options}</select> ${btn("aid", t("Board.Help"), { check: c.id }, { cls: "primary" })}` : `<span class="sc-muted">${h(t("Board.AidUsed"))}</span>`)}</div>
      </div>`;
    }).join("")}</section>`;
  }

  actionsHTML(v) {
    const live = v.status === "active";
    const cards = v.actions.map(a => {
      const state = a.resolved ? badge(t("Action.Resolved"), "ok") : a.expired ? badge(t("Action.Expired"), "muted") : a.available ? badge(t("Action.Open"), "info") : badge(a.reason ?? t("Action.Closed"), "muted");
      const cat = badge(t(`Category.${a.category}`), `cat-${a.category}`);
      const claims = a.claimedBy.length ? `<div class="sc-muted">${h(t("Board.ClaimedBy"))}: ${a.claimedBy.map(c => h(c.name)).join(", ")}</div>` : "";
      const attempts = a.attempts.length ? `<div class="sc-muted">${a.attempts.map(x => `${h(x.name)} (R${x.round})${x.total != null ? `: ${x.total}` : ""}${x.tierLabel ? ` — ${h(x.tierLabel)}` : ""}`).join("; ")}</div>` : "";
      const aps = a.approaches.map(ap => {
        const dcs = ap.dcs.filter(d => d.dc != null).map(d => `${h(d.label)} ${h(d.dc)}`).join(", ");
        return `<label class="sc-ap"><input type="radio" name="ap-${h(a.id)}" value="${h(ap.id)}"> ${h(ap.label)} <select name="ab-${h(a.id)}-${h(ap.id)}">${ap.abilities.map(ab => opt(ab, ABIL[ab] ?? ab, ab === ap.preselected)).join("")}</select>${ap.proficiency >= 1 ? ` ${badge(t("Board.Proficient"), "ok")}` : ap.proficiency >= 0.5 ? ` ${badge(t("Board.HalfProf"))}` : ""}${dcs ? ` <span class="sc-dcs">${dcs}</span>` : ""}</label>`;
      }).join("");
      const group = a.group ? `<div class="sc-group">${h(t("Board.GroupNeeds", { n: a.group.spec.count ?? `${a.group.spec.percent}%`, tiers: a.group.spec.qualify.join("/") }))}
        ${a.group.roster ? `<div>${a.group.roster.map(r => `${h(r.name)}${r.excused ? ` (${t("Board.Excused")})` : r.done ? " ✔" : ""}`).join(", ")} — ${h(t("Board.StillOwed", { n: a.group.owed }))}</div>` : ""}
        ${a.group.outcome ? `<div>${h(a.group.outcome.tierLabel)} (${a.group.outcome.qualifying}/${a.group.outcome.needed})</div>` : ""}</div>` : "";
      const busy = v.checks.some(c => c.mine && c.type !== "save" && ["declared", "contested", "frozen", "rolled", "held"].includes(c.status));
      const canAttempt = live && a.available && v.me.canAct && !a.group && !busy;
      const groupJoin = live && a.group?.status === "open" && a.group.roster?.some(r => r.pid === v.me.pid && !r.done && !r.excused);
      const prep = a.category === "preparation";
      return `<div class="sc-action ${a.available ? "" : "closed"}">
        <div class="sc-card-head"><span class="sc-card-title">${h(a.name)}</span>${cat}${state}${a.deadline ? badge(t("Board.Deadline", { round: a.deadline }), a.deadline === v.round && !a.resolved ? "warn" : "") : ""}${a.stage ? badge(t("Board.Stage", { cur: a.stage.current + 1, of: a.stage.of })) : ""}</div>
        ${a.description ? `<p class="sc-sub">${h(a.description)}</p>` : ""}
        ${claims}${attempts}${group}
        ${(canAttempt || groupJoin) && aps ? `<div class="sc-aps">${aps}</div>` : ""}
        ${canAttempt ? `<div class="sc-row">${prep ? `<select name="ben-${h(a.id)}"><option value="">${h(t("Board.ForMyself"))}</option>${v.party.filter(p => p.pid !== v.me.pid).map(p => opt(p.pid, t("Board.ToBenefit", { name: p.name }))).join("")}</select>` : ""}
          <input type="text" name="via-${h(a.id)}" placeholder="${h(t("Board.ViaPlaceholder"))}"> ${btn("declare", t("Board.Attempt"), { "action-id": a.id }, { cls: "primary" })}</div>` : ""}
        ${groupJoin ? btn("joinGroup", t("Board.JoinGroup"), { "action-id": a.id, group: a.group.id }, { cls: "primary" }) : ""}
      </div>`;
    }).join("");
    return `<section class="sc-actions-list"><h3>${h(v.me.canAct && live && !v.checks.some(c => c.mine && c.type !== "save" && c.status !== "complete" && c.status !== "superseded") ? t("Board.WhatYouCanTry") : t("Board.Actions"))}</h3>${cards || `<div class="sc-card sc-muted">${h(t("Board.NoActions"))}</div>`}</section>`;
  }

  knowledgeHTML(v) {
    if (!v.clues.length && !v.learned.length) return "";
    return `<section class="sc-knowledge"><h3>${h(t("Board.Known"))}</h3>
      ${v.learned.map(k => `<div>${h(k.label)} ${btn("share", t("Board.Share"), { key: k.key })}</div>`).join("")}
      ${v.clues.map(c => `<div><strong>${h(c.title)}</strong>: ${h(c.text)} <span class="sc-muted">${h(c.from.join(", "))}</span> ${btn("share", t("Board.Share"), { key: c.key })}</div>`).join("")}
    </section>`;
  }

  proposalHTML(v) {
    const mine = v.proposals.map(p => `<li>${h(p.text)} — ${badge(p.status === "pending" ? t("Board.WaitingGM") : p.status, p.status === "pending" ? "info" : "")} ${h(p.status === "pending" ? "" : p.message)}</li>`).join("");
    if (v.status !== "active" && !mine) return "";
    const L = this.preview ? null : labels();
    const skillOpts = L ? [...Object.entries(L.skills).map(([k, l]) => opt(`skill:${k}`, l)), ...Object.entries(L.tools).map(([k, l]) => opt(`tool:${k}`, l)), ...Object.entries(L.abilities).map(([k, l]) => opt(`ability:${k}`, l))].join("") : "";
    // every field is labelled; fields that do not apply to the chosen kind are hidden (see bind)
    const field = (forKinds, label, control) => `<label class="sc-f" data-for="${forKinds}"><span>${h(label)}</span>${control}</label>`;
    return `<section class="sc-propose"><details ${this._proposeOpen ? "open" : ""}><summary>${h(t("Board.ProposeSummary"))}</summary>
      <div class="sc-row sc-wrap">${field("approach newAction resource retry", t("Board.ProposalKind"), `<select name="p-kind">${opt("approach", t("Proposal.Approach"))}${opt("newAction", t("Proposal.NewAction"))}${opt("resource", t("Proposal.Resource"))}${opt("retry", t("Proposal.Retry"))}</select>`)}
      ${field("approach resource retry", t("Board.ProposalAction"), `<select name="p-action"><option value="">${h(t("Board.AnyAction"))}</option>${v.actions.map(a => opt(a.id, a.name)).join("")}</select>`)}
      ${field("approach newAction", t("Board.ProposalApproach"), `<select name="p-approach"><option value="">—</option>${skillOpts}</select>`)}
      ${field("newAction", t("Board.ProposalName"), `<input type="text" name="p-name">`)}
      ${field("resource", t("Board.ProposalResource"), `<input type="text" name="p-resource">`)}</div>
      <label class="sc-f wide" data-for="approach newAction resource retry"><span>${h(t("Board.ProposalText"))}</span><textarea name="p-text" rows="2"></textarea></label>
      ${btn("propose", t("Board.SendProposal"), {}, { cls: "primary" })}
      </details>${mine ? `<ul class="sc-proposals">${mine}</ul>` : ""}</section>`;
  }

  logHTML(v) {
    return `<section class="sc-log"><details><summary>${h(t("Board.Log"))}</summary><ul>${v.log.slice().reverse().map(e => `<li>${h(e.text)}</li>`).join("")}</ul></details></section>`;
  }

  async onChange(kind, el) {
    const checkId = el.dataset.check;
    if (kind === "approach") return this.send({ type: "changeDeclaration", checkId, approachId: el.value });
    if (kind === "ability") return this.send({ type: "changeDeclaration", checkId, ability: el.value });
    if (kind === "advantage") return this.send({ type: "electAdvantage", checkId, awardId: el.checked ? el.dataset.award : null });
    if (kind === "hold") return this.send({ type: "requestHold", checkId, value: el.checked });
  }

  async onAction(action, el) {
    const v = this.view;
    const checkId = el.dataset.check;
    if (this.preview && action !== "perspective") return ui.notifications.warn(game.i18n.localize("SKILLCHALLENGES.Board.PreviewOnly"));
    switch (action) {
      case "perspective": this.pid = el.dataset.pid; return this.render();
      case "pass": return this.send({ type: "pass" });
      case "wait": return this.send({ type: "wait" });
      case "unpass": return this.send({ type: "clearReadiness" });
      case "declare": {
        const aid = el.dataset.actionId;
        const ap = this.element.querySelector(`input[name="ap-${aid}"]:checked`)?.value;
        if (!ap) return ui.notifications.warn(t("Board.ChooseApproach"));
        const ability = this.val(`ab-${aid}-${ap}`);
        const beneficiary = this.val(`ben-${aid}`) || undefined;
        const via = this.val(`via-${aid}`) || undefined;
        const res = await this.send({ type: "declare", actionId: aid, approachId: ap, ability, beneficiary, via });
        if (res?.result?.rejected) { ui.notifications.warn(res.result.reason); this.render(); }
        return res;
      }
      case "joinGroup": {
        const aid = el.dataset.actionId;
        const ap = this.element.querySelector(`input[name="ap-${aid}"]:checked`)?.value;
        if (!ap) return ui.notifications.warn(t("Board.ChooseApproach"));
        const res = await this.send({ type: "declareGroupRoll", groupId: el.dataset.group, approachId: ap, ability: this.val(`ab-${aid}-${ap}`) });
        if (res?.ok && res.result?.checkId && !this.preview) return client.rollCheck(this.runId, res.result.checkId);
        return;
      }
      case "roll": if (this.preview) return; return client.rollCheck(this.runId, checkId);
      case "reconfirm": return this.send({ type: "reconfirm", checkId });
      case "cancel": return this.send({ type: "cancelCheck", checkId });
      case "benefit": return this.send({ type: "requestBenefit", checkId, awardId: this.val(`benefit-${checkId}`), count: Number(this.val(`count-${checkId}`) || 1) });
      case "invite": {
        const picks = await chooseMany(t("Board.Invite"), t("Board.InviteHint"), v.party.filter(p => p.pid !== v.me.pid).map(p => ({ value: p.pid, label: p.name })));
        if (picks?.length) return this.send({ type: "inviteToCheck", checkId, pids: picks });
        return;
      }
      case "attach": {
        if (this.preview) return;
        const c = v.checks.find(x => x.id === checkId);
        const frozen = c.status === "frozen" ? { ok: true } : await this.send({ type: "roll", checkId });
        if (!frozen?.ok) return;
        const rolls = candidateChatRolls({ participants: { [v.me.pid]: { actorUuid: v.me.actorUuid, tokenUuids: v.me.tokenUuids } } }, v.me.pid);
        if (!rolls.length) { await this.send({ type: "rollAborted", checkId }); return ui.notifications.warn(t("Board.NoChatRolls")); }
        const pick = await chooseOne(t("Board.Attach"), t("Board.AttachPick"), rolls.map(r => ({ value: r.key, label: `${r.total} — ${r.flavor.replace(/<[^>]+>/g, "")}${r.before ? ` (${t("Board.BeforeFreeze")})` : ""}` })));
        if (!pick) return this.send({ type: "rollAborted", checkId });
        const r = rolls.find(x => x.key === pick);
        return this.send({ type: "submitResult", checkId, source: "chat", messageId: r.messageId, resultKey: r.key, nativeTotal: r.total, d20: r.d20 });
      }
      case "finalize": return this.send({ type: "finalize", checkId });
      case "reroll": {
        const rolls = candidateChatRolls({ participants: { [v.me.pid]: { actorUuid: v.me.actorUuid, tokenUuids: v.me.tokenUuids } } }, v.me.pid);
        const pick = await chooseOne(t("Board.NativeReroll"), t("Board.RerollPick"), rolls.map(r => ({ value: r.key, label: `${r.total} — ${r.flavor.replace(/<[^>]+>/g, "")}` })));
        if (!pick) return;
        const r = rolls.find(x => x.key === pick);
        const feature = await promptText(t("Board.NativeReroll"), t("Board.RerollFeature"), "");
        return this.send({ type: "nativeReroll", checkId, source: "chat", messageId: r.messageId, resultKey: r.key, nativeTotal: r.total, d20: r.d20, feature });
      }
      case "aid": return this.send({ type: "offerAid", checkId, approachId: this.val(`aid-${checkId}`) });
      case "withdrawAid": return this.send({ type: "withdrawAid", checkId });
      case "saveBonus": if (this.preview) return; return this.send({ type: "requestBenefit", pid: v.me.pid, checkId: el.dataset.check, awardId: el.dataset.award, count: 1 });
      case "rollSave": if (this.preview) return; return client.rollSave(this.runId, el.dataset.occ, v.me.pid, v);
      case "cost": return this.send({ type: "decideCost", costId: el.dataset.cost, accept: el.dataset.accept === "1" });
      case "share": {
        const picks = await chooseMany(t("Board.Share"), t("Board.ShareHint"), v.party.filter(p => p.pid !== v.me.pid).map(p => ({ value: p.pid, label: p.name })));
        if (picks?.length) return this.send({ type: "share", key: el.dataset.key, to: picks });
        return;
      }
      case "propose": {
        const kind = this.val("p-kind");
        const actionId = this.val("p-action") || undefined;
        const apRaw = this.val("p-approach");
        const approach = apRaw ? { kind: apRaw.split(":")[0], key: apRaw.split(":")[1] } : undefined;
        const text = this.val("p-text");
        if (!text?.trim()) return ui.notifications.warn(t("Board.ProposalNeedsText"));
        const res = await this.send({ type: "propose", kind, actionId: kind === "newAction" ? undefined : actionId, approach: ["approach", "newAction"].includes(kind) ? approach : undefined, text, name: kind === "newAction" ? (this.val("p-name") || undefined) : undefined, resource: kind === "resource" ? (this.val("p-resource") || undefined) : undefined });
        if (res?.ok) ui.notifications.info(res.result.ack);
        return;
      }
    }
  }
}
