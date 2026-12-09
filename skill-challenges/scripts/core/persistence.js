/**
 * Versioned JSON import/export and run migrations. Pure functions; the Foundry layer handles files and storage.
 */
import { SCHEMA_VERSION, RUN_SCHEMA_VERSION, migrateTemplate, normalizeTemplate } from "./schema.js";
import { validateTemplate } from "./validate.js";
import { clone, uniqueId } from "./util.js";

export const TEMPLATE_FORMAT = "skill-challenges.template";
export const RUN_FORMAT = "skill-challenges.run";

export function exportTemplate(t) {
  return { format: TEMPLATE_FORMAT, version: SCHEMA_VERSION, exportedAt: new Date().toISOString(), template: clone(t) };
}

/**
 * Parse a JSON export. Returns { ok, template, errors, warnings, notes, collision }.
 * An unrelated template with a colliding ID is reported so the GM can create a copy or replace explicitly.
 */
export function importTemplateJSON(raw, { existing = [], participants = null, skills = null, tools = null } = {}) {
  let data = raw;
  if (typeof raw === "string") {
    try { data = JSON.parse(raw); } catch (e) { return { ok: false, errors: [{ path: "file", message: `Not valid JSON: ${e.message}` }], warnings: [] }; }
  }
  if (data?.format !== TEMPLATE_FORMAT) return { ok: false, errors: [{ path: "format", message: "This is not a Skill Challenges template export." }], warnings: [] };
  if (data.version > SCHEMA_VERSION) return { ok: false, errors: [{ path: "version", message: `Exported by a newer version (schema ${data.version}).` }], warnings: [] };
  const { template, notes } = migrateTemplate(data.template);
  const v = validateTemplate(template, { participants, skills, tools });
  const clash = existing.find(e => e.id === template.id);
  let collision = null;
  if (clash) collision = { id: clash.id, name: clash.name, sameTemplate: clash.name === template.name };
  return { ok: v.ok, template, errors: v.errors, warnings: v.warnings, notes, collision };
}

export function asCopy(template, existingIds) {
  const t = clone(template);
  t.id = uniqueId(`${t.name} copy`, new Set(existingIds), "tpl");
  t.name = `${t.name} (copy)`;
  return t;
}

/** Upgrade a stored run. Each step only adds or renames fields; history is never rewritten. */
export function migrateRun(raw) {
  const run = clone(raw);
  const notes = [];
  if (!run.schema || run.schema < 2) {
    run.reminders ??= [];
    run.overrides ??= [];
    run.usedResults ??= {};
    run.triggerCounts ??= {};
    run.deadlineFired ??= {};
    run.costs ??= {};
    run.groups ??= {};
    for (const p of Object.values(run.participants ?? {})) { p.spent ??= []; p.readiness ??= "none"; }
    run.def = migrateTemplate(run.def).template;
    run.schema = 2;
    notes.push("Upgraded run to schema 2.");
  }
  if (run.schema > RUN_SCHEMA_VERSION) throw new Error(`This run was saved by a newer version (schema ${run.schema}).`);
  return { run, notes };
}

export function exportRun(run) {
  return { format: RUN_FORMAT, version: RUN_SCHEMA_VERSION, exportedAt: new Date().toISOString(), run: clone(run) };
}
