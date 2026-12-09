/**
 * Deterministic test adapter: fixed totals, fixed dice faces, fake actors.
 * Any die the engine rolls without a queued face throws, so tests prove exactly which dice were rolled.
 */
import { createRun, dispatch } from "../skill-challenges/scripts/core/engine.js";
import { normalizeTemplate } from "../skill-challenges/scripts/core/schema.js";
import { WATCHTOWER } from "../skill-challenges/scripts/core/examples/watchtower.js";
import { projectForPC, projectForGM } from "../skill-challenges/scripts/core/projection.js";

export const NATIVE_ABILITY = {
  skill: { ath: "str", acr: "dex", slt: "dex", ste: "dex", arc: "int", his: "int", inv: "int", nat: "int", rel: "int", ani: "wis", ins: "wis", med: "wis", prc: "wis", sur: "wis", dec: "cha", itm: "cha", prf: "cha", per: "cha" },
  tool: { thief: "dex", weaver: "dex", cartographer: "wis", carpenter: "str", tinker: "dex", herb: "int" }
};

export const PCS = {
  elin: { name: "Elin", abilities: { str: -1, dex: 3, con: 1, int: 3, wis: 1, cha: 0 }, skills: { inv: 1, nat: 0.5 }, tools: { weaver: 1 } },
  corin: { name: "Corin", abilities: { str: 1, dex: 1, con: 1, int: 2, wis: 1, cha: 0 }, skills: { ath: 1, inv: 1 }, tools: {} },
  bram: { name: "Bram", abilities: { str: 3, dex: 0, con: 2, int: -1, wis: 0, cha: 0 }, skills: { ath: 1 }, tools: {} },
  dara: { name: "Dara", abilities: { str: 2, dex: 2, con: 1, int: 0, wis: 2, cha: 1 }, skills: { prc: 1, acr: 1 }, tools: { thief: 1 } }
};

export const USERS = {
  gm: { id: "gm1", isGM: true },
  gm2: { id: "gm2", isGM: true },
  ann: { id: "ann", isGM: false }, // plays Elin
  ben: { id: "ben", isGM: false }, // plays Corin
  cat: { id: "cat", isGM: false }, // plays Bram
  dee: { id: "dee", isGM: false }  // plays Dara
};

export const OWNERS = { elin: ["ann"], corin: ["ben"], bram: ["cat"], dara: ["dee"] };

export function makeCtx({ pcs = PCS } = {}) {
  let n = 0;
  let t = 1000;
  const d4Queue = [];
  const formulaQueue = [];
  const ctx = {
    idGen: (p = "id") => `${p}${++n}`,
    now: () => ++t,
    d4: () => {
      if (!d4Queue.length) throw new Error("Unexpected d4 roll (no fixed face queued)");
      return d4Queue.shift();
    },
    rollFormula: (f) => {
      if (!formulaQueue.length) throw new Error(`Unexpected damage roll ${f}`);
      return { total: formulaQueue.shift() };
    },
    prof: (pid, ap) => {
      const pc = pcs[pid];
      if (!pc || !ap) return 0;
      if (ap.kind === "skill") return pc.skills[ap.key] ?? 0;
      if (ap.kind === "tool") return pc.tools[ap.key] ?? 0;
      return 0;
    },
    abilityMod: (pid, ab) => pcs[pid]?.abilities[ab] ?? 0,
    nativeAbility: (ap) => ap.kind === "ability" ? ap.key : (NATIVE_ABILITY[ap.kind]?.[ap.key] ?? "int"),
    queueD4: (...faces) => d4Queue.push(...faces),
    queueDamage: (...totals) => formulaQueue.push(...totals),
    pending: () => ({ d4: d4Queue.length, damage: formulaQueue.length })
  };
  return ctx;
}

export function participants(ids = ["elin", "corin", "bram", "dara"]) {
  return ids.map(id => ({ id, name: PCS[id]?.name ?? id, actorUuid: `Actor.${id}`, owners: OWNERS[id] ?? [], tokenUuids: [] }));
}

export function watchtower(overrides = {}) {
  return normalizeTemplate({ ...structuredClone(WATCHTOWER), ...overrides });
}

/** Small driver that throws on unexpected errors and keeps request ids unique. */
export function driver(template = watchtower(), ids) {
  const ctx = makeCtx();
  const run = createRun(template, participants(ids), ctx);
  let r = 0;
  const api = {
    run, ctx,
    do(user, cmd, { expectError = false } = {}) {
      const res = dispatch(run, { requestId: cmd.requestId ?? `req${++r}`, user, ...cmd }, ctx);
      if (!expectError && !res.ok) throw new Error(`${cmd.type} failed: ${res.error.code} ${res.error.message}`);
      if (expectError && res.ok && !res.result?.rejected) throw new Error(`${cmd.type} unexpectedly succeeded`);
      return res;
    },
    gm(cmd, opts) { return api.do(USERS.gm, cmd, opts); },
    as(pid, cmd, opts) { return api.do(USERS[ownerKey(pid)], { pid, ...cmd }, opts); },
    /** declare -> optional aid -> roll -> fixed result */
    check(pid, actionId, approachId, nativeTotal, { ability, aid = [], faces = {}, benefits = [], banes = [], hold, beneficiary } = {}) {
      const d = api.as(pid, { type: "declare", actionId, approachId, ability, beneficiary });
      const checkId = d.result.checkId;
      for (const a of aid) api.as(a.pid, { type: "offerAid", checkId, approachId: a.approachId });
      for (const b of benefits) api.as(pid, { type: "requestBenefit", checkId, awardId: b.awardId, count: b.count ?? 1 });
      for (const b of banes) api.gm({ type: "addBane", checkId, awardId: b.awardId, count: b.count ?? 1 });
      api.as(pid, { type: "roll", checkId });
      const res = api.as(pid, { type: "submitResult", checkId, nativeTotal, source: "fixed", faces, hold });
      return { checkId, ...res.result };
    },
    close() {
      const p = api.gm({ type: "previewRoundClose" }).result;
      return { preview: p, close: api.gm({ type: "closeRound", previewSeq: p.previewSeq }).result };
    },
    view(pid, opts) { return projectForPC(run, ctx, pid, opts); },
    gmView() { return projectForGM(run, ctx); }
  };
  return api;
}

export function ownerKey(pid) {
  return { elin: "ann", corin: "ben", bram: "cat", dara: "dee" }[pid] ?? "gm";
}

/** Serialize a player view; used to prove hidden strings never appear. */
export function dump(view) {
  return JSON.stringify(view);
}
