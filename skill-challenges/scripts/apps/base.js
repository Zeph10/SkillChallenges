/**
 * Shared ApplicationV2 base: renders an HTML string from `body(context)`, routes every [data-action] click to
 * `onAction`, and keeps the scroll position across re-renders.
 */
import { esc } from "../foundry/constants.js";

const { ApplicationV2 } = foundry.applications.api;

export class ScApp extends ApplicationV2 {
  static DEFAULT_OPTIONS = {
    classes: ["skill-challenges", "sc-app"],
    window: { resizable: true },
    position: { width: 760, height: 680 }
  };

  async _renderHTML(context) {
    return this.body(context);
  }

  _replaceHTML(result, content) {
    const scroll = content.querySelector(".sc-scroll")?.scrollTop ?? 0;
    content.innerHTML = result;
    const s = content.querySelector(".sc-scroll");
    if (s) s.scrollTop = scroll;
  }

  _onClickAction(event, target) {
    event.preventDefault?.();
    Promise.resolve(this.onAction?.(target.dataset.action, target, event)).catch(err => {
      console.error(err);
      ui.notifications.error(err.message);
    });
  }

  async _onRender(context, options) {
    await super._onRender?.(context, options);
    this.element.querySelectorAll("[data-change]").forEach(el => {
      el.addEventListener("change", ev => Promise.resolve(this.onChange?.(el.dataset.change, el, ev)).catch(err => ui.notifications.error(err.message)));
    });
    this.bind?.();
  }

  /** Read a named input inside a container (or the whole app). */
  val(name, root = this.element) {
    const el = root.querySelector(`[name="${name}"]`);
    if (!el) return undefined;
    if (el.type === "checkbox") return el.checked;
    return el.value;
  }

  body() { return ""; }
}

export const h = esc;

export function opt(value, label, selected) {
  return `<option value="${esc(value)}" ${selected ? "selected" : ""}>${esc(label)}</option>`;
}

export function btn(action, label, data = {}, { cls = "", title = "", disabled = false, icon = "" } = {}) {
  if ("action" in data) throw new Error("btn(): use another data key than \"action\"; it would overwrite data-action");
  const attrs = Object.entries(data).map(([k, v]) => `data-${k}="${esc(v)}"`).join(" ");
  return `<button type="button" class="sc-btn ${cls}" data-action="${action}" ${attrs} ${title ? `title="${esc(title)}" data-tooltip="${esc(title)}"` : ""} ${disabled ? "disabled" : ""}>${icon ? `<i class="${icon}"></i> ` : ""}${esc(label)}</button>`;
}

export function badge(text, cls = "") {
  return `<span class="sc-badge ${cls}">${esc(text)}</span>`;
}

/** Prompt for a short text (reason, name). Resolves null when cancelled. */
export async function promptText(title, label, initial = "") {
  try {
    return await foundry.applications.api.DialogV2.prompt({
      window: { title },
      content: `<label class="sc-prompt">${esc(label)}<input type="text" name="value" value="${esc(initial)}" autofocus></label>`,
      ok: { label: game.i18n.localize("SKILLCHALLENGES.UI.OK"), callback: (event, button) => button.form.elements.value.value }
    });
  } catch { return null; }
}

export async function confirmBox(title, html) {
  try {
    return await foundry.applications.api.DialogV2.confirm({ window: { title }, content: html });
  } catch { return false; }
}

/** Choose one value from a list. */
export async function chooseOne(title, label, options) {
  const select = `<select name="value">${options.map(o => opt(o.value, o.label)).join("")}</select>`;
  try {
    return await foundry.applications.api.DialogV2.prompt({
      window: { title },
      content: `<label class="sc-prompt">${esc(label)}${select}</label>`,
      ok: { label: game.i18n.localize("SKILLCHALLENGES.UI.OK"), callback: (event, button) => button.form.elements.value.value }
    });
  } catch { return null; }
}

/** Choose several values (checkboxes). */
export async function chooseMany(title, label, options) {
  const boxes = options.map(o => `<label class="sc-checkbox"><input type="checkbox" name="v" value="${esc(o.value)}" ${o.checked ? "checked" : ""}> ${esc(o.label)}</label>`).join("");
  try {
    return await foundry.applications.api.DialogV2.prompt({
      window: { title },
      content: `<div class="sc-prompt"><p>${esc(label)}</p>${boxes}</div>`,
      ok: { label: game.i18n.localize("SKILLCHALLENGES.UI.OK"), callback: (event, button) => [...button.form.querySelectorAll('input[name="v"]:checked')].map(i => i.value) }
    });
  } catch { return null; }
}

export async function showHTML(title, html, { width = 560 } = {}) {
  return foundry.applications.api.DialogV2.prompt({ window: { title }, position: { width }, content: `<div class="skill-challenges sc-dialog">${html}</div>`, ok: { label: game.i18n.localize("SKILLCHALLENGES.UI.Close") } }).catch(() => null);
}
