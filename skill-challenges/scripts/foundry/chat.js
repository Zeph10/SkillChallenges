/**
 * Chat output. Every card is addressed to exactly its audience; hidden DCs and unrevealed sources never appear.
 */
import { MODULE_ID, FLAG, esc, docClass } from "./constants.js";
import { findAction } from "../core/schema.js";
import { tierLabel } from "../core/tiers.js";
import { labels } from "./adapter.js";
import { playerRecap, gmRecap, recapText } from "../core/recap.js";
import { messageMode } from "./rolls.js";

const render = (path, data) => foundry.applications.handlebars.renderTemplate(`modules/${MODULE_ID}/templates/${path}`, data);

function gmIds() {
  return game.users.filter(u => u.isGM).map(u => u.id);
}

function ownersOfPids(run, pids) {
  return [...new Set(pids.flatMap(p => run.participants[p]?.owners ?? []))];
}

function approachText(ap) {
  if (!ap) return "";
  const L = labels();
  if (ap.label) return ap.label;
  return ap.kind === "skill" ? L.skills[ap.key] : ap.kind === "tool" ? L.tools[ap.key] : L.abilities[ap.key];
}

export async function postCheckCard(run, check, diceRolls = []) {
  const action = findAction(run.def, check.actionId);
  const ap = action?.approaches.find(a => a.id === check.approachId);
  const showTier = (action?.visibility?.tierName ?? run.def.defaults.visibility.tierName) === "public";
  const hiddenAction = action?.hidden && !run.partyKnowledge[`action:${action.id}`];
  let whisper = [];
  let blind = false;
  if (check.visibility === "blind") { whisper = gmIds(); blind = true; }
  else if (check.visibility === "private" || hiddenAction || (ap?.hidden && !run.partyKnowledge[`approach:${action.id}:${ap.id}`])) {
    whisper = [...new Set([...gmIds(), ...ownersOfPids(run, [check.pid, ...(check.invited ?? [])])])];
  }
  const r = check.result;
  const occ = check.type === "save" ? run.occurrences[check.occurrenceId] : null;
  const data = {
    lead: run.participants[check.pid]?.name,
    action: action ? action.name : (occ?.name ?? "Saving throw"),
    approach: check.type === "save" ? `${check.ability?.toUpperCase()} save` : approachText(ap),
    ability: check.ability?.toUpperCase(),
    native: r.nativeTotal,
    source: r.source === "manual" ? "GM entered (physical dice)" : r.source === "chat" ? "existing chat roll" : r.source === "adjudicated" ? "GM ruling" : "",
    contributions: (r.contributions ?? []).map(c => ({
      label: c.kind === "aid" ? `Aid from ${run.participants[c.pid]?.name}${c.aidKind === "half" ? " (half)" : ""}` : c.kind === "benefit" ? `Benefit ${c.pool === "party" ? "(party)" : ""}` : "Bane",
      faces: c.face != null ? `d4: ${c.face}` : (c.faces ?? []).map(f => `d4: ${f}`).join(", "),
      value: c.value > 0 ? `+${c.value}` : String(c.value)
    })),
    total: r.total,
    tier: showTier && r.tier ? (check.type === "save" ? (r.tier === "success" ? "Saved" : "Failed") : tierLabel(run.def, r.tier)) : null,
    tierClass: ["success", "exceptional"].includes(r.tier) ? "ok" : r.tier === "partial" ? "warn" : r.tier ? "bad" : "",
    outcome: action ? (action.outcomes?.[r.tier]?.text ?? "") : (occ?.playerText ?? ""),
    corrections: (check.corrections ?? []).length
  };
  const content = await render("chat-check.hbs", data);
  await docClass("ChatMessage").create({
    content,
    speaker: docClass("ChatMessage").getSpeaker({ alias: run.name }),
    whisper,
    rolls: diceRolls,
    flags: { [FLAG]: { kind: "checkCard", runId: run.id, checkId: check.id } }
  }, blind ? { messageMode: messageMode("blind") } : {});
}

export async function postConsequenceCard(run, o) {
  const lines = Object.values(o.deliveries).filter(d => d.status === "applied").map(d => {
    const who = run.participants[d.pid]?.name ?? "";
    if (d.kind === "damage") return `${who}: ${d.detail?.amount ?? d.value} ${d.type ?? ""} damage${d.detail?.mitigated ? ` (${d.detail.mitigated} prevented)` : ""}`;
    if (d.kind === "condition") return `${who}: ${d.condition}`;
    if (d.kind === "buff") return `${who}: ${d.buff?.name}`;
    if (d.kind === "none") return d.label;
    return null;
  }).filter(Boolean);
  const content = await render("chat-consequence.hbs", { name: o.name, text: o.playerText, lines });
  const whisper = o.visibility === "private" ? [...new Set([...gmIds(), ...ownersOfPids(run, o.targets.map(t => t.pid))])] : [];
  await docClass("ChatMessage").create({ content, speaker: docClass("ChatMessage").getSpeaker({ alias: run.name }), whisper, flags: { [FLAG]: { kind: "consequenceCard", runId: run.id } } });
}

export function recapHTML(text) {
  return text.split("\n").map(l => `<p>${esc(l)}</p>`).join("");
}

/** Player-safe recap to chat or a journal the players can read. */
export async function publishPlayerRecap(run, text, { where = "chat" } = {}) {
  const html = `<div class="skill-challenges sc-chat"><header><strong>${esc(run.name)}</strong><span>Recap</span></header><div class="sc-chat-body">${recapHTML(text)}</div></div>`;
  if (where === "journal") {
    const j = await docClass("JournalEntry").create({
      name: `${run.name}: recap`,
      ownership: { default: CONST.DOCUMENT_OWNERSHIP_LEVELS.OBSERVER },
      pages: [{ name: "Recap", type: "text", text: { content: html } }]
    });
    return j;
  }
  return docClass("ChatMessage").create({ content: html, speaker: docClass("ChatMessage").getSpeaker({ alias: run.name }) });
}

/**
 * GM report. Foundry sends journal entries to every client, so the full report is offered as a download and kept
 * inside the encrypted run; the GM may still choose to create a GM-only journal page.
 */
export async function gmReportJournal(run, text) {
  return docClass("JournalEntry").create({
    name: `${run.name}: GM report`,
    ownership: { default: CONST.DOCUMENT_OWNERSHIP_LEVELS.NONE },
    pages: [{ name: "GM report", type: "text", text: { content: recapHTML(text) } }]
  });
}

export function downloadText(filename, text, type = "text/plain") {
  const blob = new Blob([text], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export function recaps(run) {
  return { player: recapText(playerRecap(run, { party: true })), gm: recapText(gmRecap(run), { gm: true }) };
}
