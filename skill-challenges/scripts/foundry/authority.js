/**
 * The single active-GM authority. Every state change is executed here, one at a time, against the persisted run.
 * Other clients (players and other GMs) send commands with a targeted User#query; the authority checks the
 * sender's real permissions, executes, persists, then pushes each user only the projection they are entitled to.
 */
import { MODULE_ID, Q, PREVIEW_COMMANDS, RollClass } from "./constants.js";
import { store } from "./storage.js";
import { makeCtx, labels, participantFrom } from "./adapter.js";
import { createRun, dispatch } from "../core/engine.js";
import { projectForPC, projectForGM } from "../core/projection.js";
import { normalizeTemplate } from "../core/schema.js";
import { validateTemplate } from "../core/validate.js";
import { executeOperations, reconcileOccurrences } from "./executor.js";
import { postCheckCard, postConsequenceCard } from "./chat.js";
import { verifyResult } from "./rolls.js";

const RESULT_KEYS_FOR_PLAYERS = ["checkId", "contested", "rollRequest", "proposalId", "ack", "held", "duplicate", "rejected", "recorded", "kind", "groupId", "needed", "roster", "total", "success"];

function sanitizeResult(res, user, cmd, run) {
  if (user.isGM) return res;
  const out = { ok: res.ok, replay: res.replay ?? false };
  if (!res.ok) out.error = { code: res.error.code, message: res.error.message };
  if (res.ok && res.result) {
    out.result = {};
    for (const k of RESULT_KEYS_FOR_PLAYERS) if (k in res.result) out.result[k] = res.result[k];
    // a blind roll does not tell the roller their total
    if (["submitResult", "finalize"].includes(cmd.type)) {
      const c = run.checks[cmd.checkId];
      if (c?.visibility === "blind") delete out.result.total;
    }
  }
  return out;
}

/** Synchronous fallback dice (only if a pre-rolled pool is exhausted). */
function syncFormula(formula) {
  let total = 0;
  const f = String(formula).replace(/\s+/g, "");
  const re = /([+-]?)(\d*)d(\d+)|([+-]?)(\d+)/gi;
  let m;
  while ((m = re.exec(f))) {
    if (m[3]) {
      const n = Number(m[2] || 1), s = Number(m[3]), sign = m[1] === "-" ? -1 : 1;
      for (let i = 0; i < n; i++) total += sign * Math.ceil(CONFIG.Dice.randomUniform() * s);
    } else if (m[5]) total += (m[4] === "-" ? -1 : 1) * Number(m[5]);
  }
  return total;
}

class Authority {
  runs = new Map();
  library = { templates: [] };
  queue = Promise.resolve();
  loaded = false;
  lastPushed = new Map();

  get isActive() {
    return game.user.isGM && game.users.activeGM?.id === game.user.id;
  }

  async load() {
    if (!this.isActive) return;
    const ok = await store.ensureKey();
    if (!ok) {
      ui.notifications.warn(game.i18n.localize("SKILLCHALLENGES.Notify.KeyMissing"), { permanent: true });
      return;
    }
    this.library = await store.loadLibrary();
    for (const r of await store.loadAllRuns()) this.runs.set(r.id, r);
    this.loaded = true;
    // interrupted world operations: reconcile against markers in the world before anything else
    for (const run of this.runs.values()) {
      const changed = await reconcileOccurrences(run);
      if (changed) await store.saveRun(run);
    }
    Hooks.callAll(`${MODULE_ID}.authorityReady`);
  }

  enqueue(fn) {
    const p = this.queue.then(fn, fn);
    this.queue = p.catch(() => {});
    return p;
  }

  /* ------------------------------------------------------------ */
  /*  Library                                                      */
  /* ------------------------------------------------------------ */

  async libraryOp(op, data, user) {
    if (!user.isGM) return { ok: false, error: { code: "permission", message: "Only GMs can edit the library." } };
    return this.enqueue(async () => {
      if (op === "list") return { ok: true, templates: this.library.templates };
      if (op === "save") {
        const t = normalizeTemplate(data.template);
        const v = validateTemplate(t);
        if (!v.ok && !data.force) return { ok: false, errors: v.errors, warnings: v.warnings };
        const i = this.library.templates.findIndex(x => x.id === t.id);
        if (i >= 0) this.library.templates[i] = t; else this.library.templates.push(t);
        await store.saveLibrary(this.library);
        this.broadcastLibrary();
        return { ok: true, template: t, warnings: v.warnings };
      }
      if (op === "delete") {
        this.library.templates = this.library.templates.filter(x => x.id !== data.id);
        await store.saveLibrary(this.library);
        this.broadcastLibrary();
        return { ok: true };
      }
      return { ok: false, error: { code: "op", message: `Unknown library operation ${op}` } };
    });
  }

  broadcastLibrary() {
    for (const u of game.users.filter(u => u.isGM && u.active)) this.push(u, { kind: "library", templates: this.library.templates });
  }

  /* ------------------------------------------------------------ */
  /*  Runs                                                         */
  /* ------------------------------------------------------------ */

  async startRun({ templateId, participants, name, start = false }, user) {
    if (!user.isGM) return { ok: false, error: { code: "permission", message: "Only GMs start challenges." } };
    return this.enqueue(async () => {
      try {
        const tpl = this.library.templates.find(t => t.id === templateId);
        if (!tpl) return { ok: false, error: { code: "unknown", message: this.loaded ? "Unknown template." : game.i18n.localize("SKILLCHALLENGES.Notify.NotReady") } };
        const parts = [], seen = new Set(), missing = [];
        for (const ref of participants ?? []) {
          const doc = await fromUuid(ref);
          if (!doc || (doc.documentName === "Token" && !doc.actor)) { missing.push(ref); continue; }
          const p = participantFrom(doc);
          if (seen.has(p.id)) continue; // the same actor picked twice (sheet and linked token)
          seen.add(p.id);
          parts.push(p);
        }
        if (!parts.length) return { ok: false, error: { code: "participants", message: game.i18n.localize("SKILLCHALLENGES.Start.NoParticipants") } };
        const tmp = { participants: Object.fromEntries(parts.map(p => [p.id, p])) };
        const ctx = makeCtx(tmp);
        const run = createRun(normalizeTemplate(structuredClone(tpl)), parts, ctx, { name });
        run.combat.mode = game.settings.get(MODULE_ID, "combatDefault");
        if (start) {
          const res = dispatch(run, { type: "start", user: { id: user.id, isGM: true } }, makeCtx(run));
          if (!res.ok) console.warn(`${MODULE_ID} | run created but not started`, res.error);
        }
        this.runs.set(run.id, run);
        await store.saveRun(run);
        this.pushRun(run);
        return { ok: true, runId: run.id, missing };
      } catch (err) {
        console.error(`${MODULE_ID} | could not start a challenge`, err);
        return { ok: false, error: { code: "exception", message: `Could not start the challenge: ${err.message}` } };
      }
    });
  }

  listFor(user) {
    const out = [];
    for (const r of this.runs.values()) {
      if (r.status === "archived" && !user.isGM) continue;
      const mine = Object.values(r.participants).filter(p => p.owners.includes(user.id)).map(p => p.id);
      if (!user.isGM && !mine.length) continue;
      out.push({ id: r.id, name: r.name, status: r.status, round: r.round, phase: r.phase, pcs: mine });
    }
    return out;
  }

  viewFor(run, user) {
    const L = labels();
    const ctx = makeCtx(run);
    if (user.isGM) {
      const gm = projectForGM(run, ctx, { labels: L });
      gm.run = { ...gm.run, undo: run.undo.map(u => ({ seq: u.seq, type: u.type })) };
      return { kind: "gm", runId: run.id, gm, pcs: Object.fromEntries(run.order.map(pid => [pid, projectForPC(run, ctx, pid, { labels: L })])) };
    }
    const pcs = {};
    for (const p of Object.values(run.participants)) if (p.owners.includes(user.id)) pcs[p.id] = projectForPC(run, ctx, p.id, { labels: L });
    return { kind: "player", runId: run.id, pcs };
  }

  async push(user, payload) {
    if (user.id === game.user.id) return Hooks.callAll(`${MODULE_ID}.receive`, payload);
    try { await user.query(Q.push, payload, { timeout: 10000 }); } catch (e) { /* offline or slow: they will re-request on reconnect */ }
  }

  pushRun(run) {
    for (const u of game.users.filter(u => u.active)) {
      const v = this.viewFor(run, u);
      if (!u.isGM && !Object.keys(v.pcs).length) continue;
      const key = `${u.id}:${run.id}`;
      const hash = JSON.stringify(v);
      if (this.lastPushed.get(key) === hash) continue;
      this.lastPushed.set(key, hash);
      this.push(u, { kind: "view", view: v });
    }
  }

  /**
   * Run one command. Dice the engine will need are pre-rolled asynchronously (Foundry dice cannot evaluate
   * synchronously), by dry-running the command on a copy until no further dice are requested.
   */
  async command(runId, cmd, user) {
    return this.enqueue(async () => {
      const run = this.runs.get(runId);
      if (!run) return { ok: false, error: { code: "unknown", message: "That challenge is not loaded." } };
      const u = { id: user.id, isGM: user.isGM };
      const full = { ...cmd, user: u };
      // results that claim to come from a Foundry roll are checked against the chat message
      if (["submitResult", "nativeReroll"].includes(cmd.type) && ["native", "chat"].includes(cmd.source)) {
        const v = await verifyResult(run, full, user);
        if (!v.ok) return { ok: false, error: { code: "verify", message: v.message } };
        Object.assign(full, v.patch);
      }
      if (PREVIEW_COMMANDS.has(cmd.type)) {
        const res = dispatch(run, full, makeCtx(run));
        return sanitizeResult(res, user, cmd, run);
      }
      const { d4s, rolls, formulas } = await this.prerollFor(run, full);
      let di = 0, fi = 0;
      const ctx = makeCtx(run, {
        d4: () => (di < d4s.length ? d4s[di++] : Math.ceil(CONFIG.Dice.randomUniform() * 4)),
        rollFormula: f => (fi < formulas.length ? formulas[fi++] : { total: syncFormula(f) })
      });
      const before = run.seq;
      const res = dispatch(run, full, ctx);
      if (res.ok && !res.replay) {
        await store.saveRun(run);
        await this.afterCommand(run, full, res, rolls.slice(0, di));
        this.pushRun(run);
      }
      return sanitizeResult(res, user, cmd, run);
    });
  }

  async prerollFor(run, cmd) {
    const d4s = [], rolls = [], formulas = [];
    for (let pass = 0; pass < 5; pass++) {
      const copy = structuredClone(run);
      let di = 0, fi = 0;
      const wantD4 = [], wantF = [];
      const ctx = makeCtx(copy, {
        d4: () => (di < d4s.length ? d4s[di++] : (wantD4.push(1), 1)),
        rollFormula: f => (fi < formulas.length ? formulas[fi++] : (wantF.push(f), { total: 0 }))
      });
      try { dispatch(copy, cmd, ctx); } catch (e) { break; }
      if (!wantD4.length && !wantF.length) break;
      for (const _ of wantD4) {
        const r = await new (RollClass())("1d4").evaluate();
        rolls.push(r);
        d4s.push(r.total);
      }
      for (const f of wantF) {
        const r = await new (RollClass())(f).evaluate();
        formulas.push({ total: r.total, roll: r });
      }
    }
    return { d4s, rolls, formulas };
  }

  /** World side effects that follow a command: result cards, GM-confirmed deliveries. */
  async afterCommand(run, cmd, res, diceRolls) {
    const r = res.result ?? {};
    if (["submitResult", "finalize", "submitSave"].includes(cmd.type) && game.settings.get(MODULE_ID, "postResultCards")) {
      const check = run.checks[cmd.checkId] ?? (cmd.occurrenceId ? run.checks[run.occurrences[cmd.occurrenceId]?.saves?.[cmd.pid]?.checkId] : null);
      if (check?.result && check.status === "complete") await postCheckCard(run, check, diceRolls);
    }
    if (cmd.type === "confirmApplication" && r.operations?.length) {
      const reports = await executeOperations(run, r.operations);
      const ctx = makeCtx(run);
      for (const rep of reports) {
        dispatch(run, { type: "recordDelivery", occurrenceId: rep.occurrenceId, deliveryId: rep.deliveryId, status: rep.status, detail: rep.detail, user: { id: game.user.id, isGM: true }, requestId: `${rep.opId}:${rep.deliveryId}:${rep.status}` }, ctx);
      }
      await store.saveRun(run);
      const o = run.occurrences[r.operations[0].occurrenceId];
      if (o && o.visibility !== "gm") await postConsequenceCard(run, o);
    }
  }

  async deleteRun(runId, user) {
    if (!user.isGM) return { ok: false };
    return this.enqueue(async () => {
      this.runs.delete(runId);
      await store.deleteRun(runId);
      return { ok: true };
    });
  }

  async combatStarted(combat) {
    for (const run of this.runs.values()) {
      if (run.status !== "active") continue;
      await this.command(run.id, { type: "combatStarted", combatId: combat.id, requestId: `combat:${combat.id}:${run.id}` }, game.user);
    }
  }

  pendingAcrossRuns() {
    const out = [];
    for (const run of this.runs.values()) {
      for (const o of Object.values(run.occurrences)) {
        if (["applied", "waived", "expired", "superseded"].includes(o.status) && !o.needsReconciliation) continue;
        out.push({ runId: run.id, runName: run.name, occurrence: o });
      }
      for (const rem of run.reminders) if (rem.status === "open") out.push({ runId: run.id, runName: run.name, reminder: rem });
    }
    return out;
  }
}

export const authority = new Authority();
