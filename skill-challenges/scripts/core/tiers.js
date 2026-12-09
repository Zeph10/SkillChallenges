import { TIER_ORDER, firstDefined, isBlank } from "./util.js";

/**
 * Tier bands use inclusive lower bounds in ascending order.
 * The lowest enabled tier is the fallback and has no lower bound.
 * DC keys: failure (only used when catastrophe is enabled), partial, success, exceptional.
 */

export const DEFAULT_TIERS = [
  { key: "catastrophe", label: "Catastrophic failure", enabled: false },
  { key: "failure", label: "Failure", enabled: true },
  { key: "partial", label: "Partial success", enabled: true },
  { key: "success", label: "Success", enabled: true },
  { key: "exceptional", label: "Exceptional success", enabled: false }
];

export function tierConfig(def) {
  const byKey = new Map((def?.defaults?.tiers ?? DEFAULT_TIERS).map(t => [t.key, t]));
  return TIER_ORDER.map(key => ({ ...DEFAULT_TIERS.find(t => t.key === key), ...(byKey.get(key) ?? {}) }));
}

export function enabledTiers(def, action) {
  const overrides = action?.tiers ?? {};
  return tierConfig(def).filter(t => (overrides[t.key]?.enabled ?? t.enabled));
}

export function tierLabel(def, key) {
  return tierConfig(def).find(t => t.key === key)?.label ?? key;
}

/**
 * Effective lower bounds for one approach after inheritance: approach -> action -> challenge defaults.
 * Returns { bands: [{key,label,min}], errors: [] }. bands ascend; fallback has min null.
 */
export function effectiveBands(def, action, approach) {
  const tiers = enabledTiers(def, action);
  const errors = [];
  if (!tiers.length) return { bands: [], errors: ["No tiers are enabled."] };
  const bands = tiers.map((t, i) => {
    if (i === 0) return { key: t.key, label: t.label, min: null };
    const min = firstDefined(approach?.dcs?.[t.key], action?.dcs?.[t.key], def?.defaults?.dcs?.[t.key]);
    if (isBlank(min)) errors.push(`${t.label} has no DC after inheritance.`);
    else if (!Number.isFinite(Number(min))) errors.push(`${t.label} DC "${min}" is not a number.`);
    return { key: t.key, label: t.label, min: isBlank(min) ? null : Number(min) };
  });
  for (let i = 2; i < bands.length; i++) {
    const a = bands[i - 1], b = bands[i];
    if (a.min !== null && b.min !== null && !(b.min > a.min)) {
      errors.push(`${b.label} DC ${b.min} must be higher than ${a.label} DC ${a.min}.`);
    }
  }
  return { bands, errors };
}

export function tierForTotal(bands, total) {
  if (!bands.length) return null;
  let tier = bands[0].key;
  for (const b of bands.slice(1)) if (b.min !== null && total >= b.min) tier = b.key;
  return tier;
}

export function tierRank(key) {
  return TIER_ORDER.indexOf(key);
}

/** Preview text for the editor: every band with its boundary totals. */
export function previewBands(def, action, approach) {
  const { bands, errors } = effectiveBands(def, action, approach);
  const rows = bands.map((b, i) => {
    const next = bands[i + 1];
    const lo = b.min;
    const hi = next?.min != null ? next.min - 1 : null;
    let range;
    if (lo === null && hi === null) range = "any total";
    else if (lo === null) range = `${hi} or lower`;
    else if (hi === null) range = `${lo} or higher`;
    else range = lo === hi ? `${lo}` : `${lo}–${hi}`;
    return { key: b.key, label: b.label, min: lo, max: hi, range };
  });
  return { rows, errors };
}

/** Did removing a contribution change the tier? Ties use the same inclusive rule as resolution. */
export function contributionChangedTier(bands, total, contribution) {
  return tierForTotal(bands, total) !== tierForTotal(bands, total - contribution);
}
