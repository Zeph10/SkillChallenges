export const MODULE_ID = "skill-challenges";
export const Q = {
  command: `${MODULE_ID}.command`,
  view: `${MODULE_ID}.view`,
  list: `${MODULE_ID}.list`,
  push: `${MODULE_ID}.push`,
  key: `${MODULE_ID}.key`,
  library: `${MODULE_ID}.library`
};
export const FLAG = MODULE_ID;
export const PREVIEW_COMMANDS = new Set(["previewRoundClose", "previewFallback", "previewEndEarly", "undoPreview", "partyRestPreview"]);

export function t(key, data) {
  const k = `SKILLCHALLENGES.${key}`;
  return data ? game.i18n.format(k, data) : game.i18n.localize(k);
}

export function esc(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/** Document and Roll classes through CONFIG/namespaces, so nothing depends on bare globals that Foundry may retire. */
export const docClass = name => CONFIG[name]?.documentClass ?? globalThis[name];
export const RollClass = () => foundry.dice?.Roll ?? globalThis.Roll;
