/**
 * Client side of the protocol. Every UI goes through here. If this client is the authority the call is local;
 * otherwise it is a targeted query to the active GM (never a broadcast).
 */
import { MODULE_ID, Q } from "./constants.js";
import { authority } from "./authority.js";
import { performNativeRoll } from "./rolls.js";

class Client {
  views = new Map();       // runId -> latest view for this user
  runList = [];
  library = [];
  seqRequest = 0;

  get gm() { return game.users.activeGM; }

  async call(queryName, data, timeout = 30000) {
    const gm = this.gm;
    if (!gm) throw new Error(game.i18n.localize("SKILLCHALLENGES.Notify.NoGM"));
    if (gm.id === game.user.id) return localHandlers[queryName](data, game.user);
    return gm.query(queryName, data, { timeout });
  }

  newRequestId() {
    return `${game.user.id}-${Date.now().toString(36)}-${(++this.seqRequest).toString(36)}-${foundry.utils.randomID(4)}`;
  }

  /** Send a command. A request ID makes retries and double clicks harmless. */
  async send(runId, cmd) {
    const requestId = cmd.requestId ?? this.newRequestId();
    let res;
    try {
      res = await this.call(Q.command, { runId, cmd: { ...cmd, requestId } });
    } catch (e) {
      // network hiccup: retry once with the same request id, so the authority can deduplicate
      try { res = await this.call(Q.command, { runId, cmd: { ...cmd, requestId } }); }
      catch (e2) { ui.notifications.error(e2.message); return { ok: false, error: { message: e2.message } }; }
    }
    if (!res?.ok && res?.error) ui.notifications.warn(res.error.message);
    return res;
  }

  async refresh(runId) {
    const v = await this.call(Q.view, { runId });
    if (v?.view) this.receive({ kind: "view", view: v.view });
    return v?.view ?? null;
  }

  async list() {
    const res = await this.call(Q.list, {});
    this.runList = res?.runs ?? [];
    return this.runList;
  }

  async libraryOp(op, data = {}) {
    const res = await this.call(Q.library, { op, ...data });
    if (res?.templates) this.library = res.templates;
    if (op === "list" && res?.ok) this.library = res.templates;
    return res;
  }

  receive(payload) {
    if (payload.kind === "view") {
      this.views.set(payload.view.runId, payload.view);
      Hooks.callAll(`${MODULE_ID}.view`, payload.view.runId, payload.view);
    } else if (payload.kind === "library") {
      this.library = payload.templates;
      Hooks.callAll(`${MODULE_ID}.library`, payload.templates);
    }
  }

  /** Lead clicked Roll: freeze on the authority, roll natively here, report the result. */
  async rollCheck(runId, checkId) {
    const frozen = await this.send(runId, { type: "roll", checkId });
    if (!frozen?.ok) return frozen;
    const rr = frozen.result.rollRequest;
    let facts;
    try {
      facts = await performNativeRoll(runId, rr);
    } catch (e) {
      ui.notifications.error(e.message);
      await this.send(runId, { type: "rollAborted", checkId });
      return { ok: false };
    }
    if (!facts) return this.send(runId, { type: "rollAborted", checkId });
    return this.send(runId, { type: "submitResult", checkId, source: "native", ...facts });
  }

  /** Forced save for an owned actor: native save roll, then submit. */
  async rollSave(runId, occurrenceId, pid, view) {
    const req = await this.send(runId, { type: "requestSaveRoll", occurrenceId, pid });
    if (!req?.ok) return req;
    const checkId = req.result?.checkId ?? view?.saves?.find(s => s.occurrenceId === occurrenceId)?.checkId;
    return this.rollCheck(runId, checkId);
  }
}

export const client = new Client();

// the authority delivers to its own client through a hook (it never imports the client)
Hooks.on(`${MODULE_ID}.receive`, payload => client.receive(payload));

/** Handlers run on the authority (also used locally when this client is the authority). */
export const localHandlers = {
  [Q.command]: async ({ runId, cmd }, user) => authority.command(runId, cmd, user),
  [Q.view]: async ({ runId }, user) => {
    const run = authority.runs.get(runId);
    if (!run) return { ok: false };
    return { ok: true, view: authority.viewFor(run, user) };
  },
  [Q.list]: async (_data, user) => ({ ok: true, runs: authority.listFor(user) }),
  [Q.library]: async ({ op, ...data }, user) => {
    if (op === "start") return authority.startRun(data, user);
    if (op === "deleteRun") return authority.deleteRun(data.runId, user);
    if (op === "pending") return user.isGM ? { ok: true, items: authority.pendingAcrossRuns() } : { ok: false };
    return authority.libraryOp(op, data, user);
  }
};

function senderOf(opts) {
  const u = opts?.user;
  if (!u) return null;
  return typeof u === "string" ? game.users.get(u) : u;
}

export function registerQueries() {
  const wrap = name => async (data, opts = {}) => {
    const user = senderOf(opts);
    if (!user) return { ok: false, error: { code: "sender", message: "Unknown sender." } };
    if (!authority.isActive) return { ok: false, error: { code: "not-authority", message: "This GM is not the active authority." } };
    if (!authority.loaded) {
      const ready = await Promise.race([
        new Promise(res => Hooks.once(`${MODULE_ID}.authorityReady`, () => res(true))),
        new Promise(res => setTimeout(() => res(false), 15000))
      ]);
      if (!ready) return { ok: false, error: { code: "not-ready", message: game.i18n.localize("SKILLCHALLENGES.Notify.NotReady") } };
    }
    return localHandlers[name](data, user);
  };
  CONFIG.queries[Q.command] = wrap(Q.command);
  CONFIG.queries[Q.view] = wrap(Q.view);
  CONFIG.queries[Q.list] = wrap(Q.list);
  CONFIG.queries[Q.library] = wrap(Q.library);
  // pushes from the authority arrive here (any client)
  CONFIG.queries[Q.push] = async (payload, opts = {}) => {
    const sender = senderOf(opts);
    if (!sender?.isGM) return false;
    client.receive(payload);
    return true;
  };
  // GM key sharing between GMs only
  CONFIG.queries[Q.key] = async (_data, opts = {}) => {
    if (!senderOf(opts)?.isGM || !game.user.isGM) return { key: null };
    const { store } = await import("./storage.js");
    return { key: store.key };
  };
}
