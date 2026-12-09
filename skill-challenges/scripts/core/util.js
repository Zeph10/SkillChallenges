/**
 * Small, dependency-free helpers shared by the rules engine.
 * Nothing in scripts/core may touch Foundry globals, so the engine can run in Node tests.
 */

export const TIER_ORDER = ["catastrophe", "failure", "partial", "success", "exceptional"];
export const ABILITIES = ["str", "dex", "con", "int", "wis", "cha"];
export const CATEGORIES = ["threat", "obstacle", "boon", "preparation"];

export function clone(value) {
  if (value === undefined) return undefined;
  return structuredClone(value);
}

export function isBlank(v) {
  return v === undefined || v === null || v === "";
}

/** Blank means "inherit"; explicit 0 is a real value. */
export function firstDefined(...values) {
  for (const v of values) if (!isBlank(v)) return v;
  return null;
}

export function slugify(text, fallback = "item") {
  const s = String(text ?? "")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return s || fallback;
}

/** Generate an ID unique within `taken` from a human label. Deterministic for the same input order. */
export function uniqueId(label, taken, prefix = "") {
  const base = (prefix ? `${prefix}-` : "") + slugify(label);
  let id = base;
  let n = 2;
  while (taken.has(id)) id = `${base}-${n++}`;
  taken.add(id);
  return id;
}

export function stableSort(list, keyFn) {
  return list
    .map((v, i) => ({ v, i, k: keyFn(v) }))
    .sort((a, b) => {
      for (let j = 0; j < a.k.length; j++) {
        if (a.k[j] < b.k[j]) return -1;
        if (a.k[j] > b.k[j]) return 1;
      }
      return a.i - b.i;
    })
    .map(x => x.v);
}

export function clamp(v, min, max) {
  if (!isBlank(min) && v < min) return min;
  if (!isBlank(max) && v > max) return max;
  return v;
}

export function halfAid(face) {
  return Math.ceil(face / 2);
}

export function sum(list) {
  return list.reduce((a, b) => a + b, 0);
}

export class EngineError extends Error {
  constructor(code, message, details = {}) {
    super(message ?? code);
    this.code = code;
    this.details = details;
  }
}

export function fail(code, message, details) {
  throw new EngineError(code, message, details);
}

/** Default id generator; Foundry layer injects foundry.utils.randomID. */
export function makeIdGen(seed = 0) {
  let n = seed;
  return (prefix = "id") => `${prefix}${(++n).toString(36).padStart(4, "0")}`;
}
