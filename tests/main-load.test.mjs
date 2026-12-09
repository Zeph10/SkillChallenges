import { test } from "node:test";
import assert from "node:assert/strict";
import "./foundry-stubs.js";

test("module entry point evaluates and registers its hooks", async () => {
  const registered = [];
  globalThis.Hooks.once = (name, fn) => registered.push(name);
  globalThis.Hooks.on = (name, fn) => { registered.push(name); return 1; };
  await import("../skill-challenges/scripts/main.js");
  for (const h of ["init", "ready", "getSceneControlButtons", "combatStart", "userConnected"]) assert.ok(registered.includes(h), h);
});
