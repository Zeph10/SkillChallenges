/**
 * Recaps. Player recaps use only what the audience is entitled to know; hidden items leave no rows, counts or gaps.
 */
import { allActions, findAction } from "./schema.js";
import { effectiveBands, tierForTotal, tierLabel } from "./tiers.js";
import { knows, dcKey } from "./knowledge.js";

function visibleToAudience(run, key, audience) {
  // audience: { party: true } or { pid }
  if (audience.party) return !!run.partyKnowledge[key] || knowsByDefault(run, key);
  return knows(run, audience.pid, key);
}

function knowsByDefault(run, key) {
  // knows() with a pid that has no personal knowledge
  return knows({ ...run, knowledge: {} }, "__nobody__", key);
}

/** Count an assist only if removing it changes the tier AND the crossed threshold is known to the audience. */
function assistsThatChangedTier(run, audience) {
  let n = 0;
  for (const c of Object.values(run.checks)) {
    if (c.status !== "complete" || !c.result?.total || !c.frozen?.bands) continue;
    if (c.visibility !== "public" && !(audience.pid && c.pid === audience.pid)) continue;
    const bands = c.frozen.bands;
    for (const a of c.aid.filter(x => x.status === "committed" && x.changedTier)) {
      const without = tierForTotal(bands, c.result.total - a.contribution);
      const crossed = bands.filter(b => b.min !== null && b.min > c.result.total - a.contribution && b.min <= c.result.total);
      const known = crossed.every(b => visibleToAudience(run, dcKey(c.actionId, c.frozen.approachId, b.key), audience));
      if (without !== c.result.tier && known) n += 1;
    }
  }
  return n;
}

export function playerRecap(run, audience = { party: true }) {
  const show = a => !a.hidden || visibleToAudience(run, `action:${a.id}`, audience);
  const actions = allActions(run.def).filter(a => a.category !== "preparation").filter(show);
  const objectives = actions.filter(a => a.required).map(a => ({ name: a.name, resolved: run.actions[a.id].resolved }));
  const obstaclesPassed = actions.filter(a => a.category === "obstacle" && run.actions[a.id].resolved).length;
  const threatsNeutralized = actions.filter(a => a.category === "threat" && run.actions[a.id].resolved).length;
  const boons = run.items.filter(i => i.visibility !== "gm").map(i => ({ name: i.name, lost: i.lost }));
  const foundBoons = actions.filter(a => a.category === "boon" && run.actions[a.id].resolved).map(a => a.name);
  const consequences = Object.values(run.occurrences).filter(o => o.visibility === "public" || (o.visibility === "private" && audience.pid && o.targets.some(t => t.pid === audience.pid)) || visibleToAudience(run, `occ:${o.id}`, audience))
    .map(o => ({ name: o.name, text: o.playerText, status: o.status }));
  const clues = audience.pid ? Object.keys(run.knowledge[audience.pid] ?? {}).filter(k => k.startsWith("text:")).map(k => run.def.texts.find(t => t.id === k.slice(5))).filter(Boolean).map(t => ({ title: t.title, text: t.text }))
    : Object.keys(run.partyKnowledge).filter(k => k.startsWith("text:")).map(k => run.def.texts.find(t => t.id === k.slice(5))).filter(Boolean).map(t => ({ title: t.title, text: t.text }));
  return {
    title: run.name,
    ending: run.ending ? { name: run.ending.name, text: run.ending.playerText, extras: (run.ending.extras ?? []).filter(x => x.visibility === "public").map(x => x.playerText) } : null,
    roundsElapsed: run.round,
    objectives,
    boons,
    foundBoons,
    consequences,
    clues,
    stats: { obstaclesPassed, threatsNeutralized, assistsChangedTier: assistsThatChangedTier(run, audience) }
  };
}

export function gmRecap(run) {
  const player = playerRecap(run, { party: true });
  const hiddenActions = allActions(run.def).filter(a => a.hidden);
  return {
    ...player,
    ending: run.ending,
    // boons nobody resolved or even attempted; required ones are already reported under Objectives
    undiscoveredBoons: allActions(run.def).filter(a => a.category === "boon" && !a.required && !run.actions[a.id].resolved && !Object.values(run.checks).some(c => c.actionId === a.id)).map(a => ({ name: a.name, hidden: !!a.hidden })),
    hiddenActions: hiddenActions.map(a => ({ name: a.name, resolved: run.actions[a.id].resolved })),
    occurrences: Object.values(run.occurrences).map(o => ({ id: o.id, name: o.name, visibility: o.visibility, status: o.status, timing: o.timing.kind, encounter: o.encounter, gmText: o.gmText, targets: o.targets.map(t => t.name) })),
    deferredCombat: Object.values(run.occurrences).filter(o => o.timing.kind === "encounter" && !["applied", "waived", "expired", "superseded"].includes(o.status)).map(o => ({ id: o.id, name: o.name, encounter: o.encounter })),
    overrides: run.overrides,
    reminders: run.reminders,
    awards: run.awards.map(a => ({ kind: a.kind, owner: a.owner, count: a.count, spent: a.spent, status: a.status, source: a.source })),
    knowledge: Object.fromEntries(Object.entries(run.knowledge).map(([pid, k]) => [run.participants[pid]?.name ?? pid, Object.keys(k)])),
    log: run.log.map(e => ({ seq: e.seq, round: e.round, type: e.type, data: e.data, gmOnly: e.gmOnly }))
  };
}

/** Plain-text renderings used for chat cards and journal pages (the Foundry layer wraps them in HTML). */
export function recapText(recap, { gm = false } = {}) {
  const L = [];
  L.push(`${recap.title}`);
  if (recap.ending) {
    L.push(`Ending: ${recap.ending.name}`);
    if (recap.ending.text || recap.ending.playerText) L.push(recap.ending.text ?? recap.ending.playerText);
    for (const x of recap.ending.extras ?? []) L.push(typeof x === "string" ? x : (gm ? (x.gmText || x.playerText) : x.playerText));
  }
  L.push(`Rounds: ${recap.roundsElapsed}`);
  if (recap.objectives.length) L.push("Objectives: " + recap.objectives.map(o => `${o.name} ${o.resolved ? "✔" : "✘"}`).join("; "));
  const kept = recap.boons.filter(b => !b.lost).map(b => b.name);
  if (kept.length) L.push("Gained: " + kept.join(", "));
  const lost = recap.boons.filter(b => b.lost).map(b => b.name);
  if (lost.length) L.push("Lost: " + lost.join(", "));
  // waived, expired or superseded consequences never happened: players don't see them, the GM sees why
  const NOT_HAPPENED = ["waived", "expired", "superseded"];
  const cons = gm ? recap.consequences : recap.consequences.filter(c => !NOT_HAPPENED.includes(c.status));
  if (cons.length) L.push("Consequences: " + cons.map(c => (gm && NOT_HAPPENED.includes(c.status) ? `${c.name} (${c.status})` : c.name)).join(", "));
  L.push(`Obstacles passed: ${recap.stats.obstaclesPassed} · Threats neutralized: ${recap.stats.threatsNeutralized} · Assists that changed a result: ${recap.stats.assistsChangedTier}`);
  if (gm) {
    if (recap.deferredCombat?.length) L.push("Deferred combat effects: " + recap.deferredCombat.map(o => `${o.name}${o.encounter ? ` (${o.encounter})` : ""}`).join(", "));
    if (recap.undiscoveredBoons?.length) L.push("Untouched boons: " + recap.undiscoveredBoons.map(b => b.name).join(", "));
    if (recap.overrides?.length) L.push("GM overrides: " + recap.overrides.map(o => `${o.kind}${o.reason ? ` (${o.reason})` : ""}`).join("; "));
    const privates = recap.occurrences?.filter(o => o.visibility !== "public") ?? [];
    if (privates.length) L.push("Private effects: " + privates.map(o => `${o.name} [${o.status}]`).join(", "));
  }
  return L.join("\n");
}
