import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKey, seal, open, fingerprint } from "../skill-challenges/scripts/core/crypto.js";
import { WATCHTOWER } from "../skill-challenges/scripts/core/examples/watchtower.js";

test("sealed GM data reveals nothing and round-trips", async () => {
  const k = await generateKey();
  const env = await seal(k, WATCHTOWER);
  const s = JSON.stringify(env);
  assert.ok(!/scout|grille|thieves/i.test(s));
  assert.deepEqual(await open(k, env), WATCHTOWER);
  assert.equal(env.fp, await fingerprint(k));
  const other = await generateKey();
  await assert.rejects(open(other, env));
});
