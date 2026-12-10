// 1.1.2: undo a pass (player) and the GM hard reset to the start of the round.
import test from "node:test";
import assert from "node:assert/strict";
import { driver } from "./harness.js";

test("player can take back a pass; GM reset restores action, Aid, condition and eligibility", () => {
  const d = driver();
  d.gm({ type: "start" });
  if (d.run.phase === "preparation") d.gm({ type: "beginRounds" });
  const pid = d.run.order[0];
  d.as(pid, { type: "pass" });
  assert.equal(d.view(pid).me.readiness, "passed");
  d.as(pid, { type: "clearReadiness" });
  assert.equal(d.view(pid).me.readiness, "none");
  assert.equal(d.view(pid).me.canAct, true);

  // worst case: passed, marked absent and ineligible, action and Aid switched off
  d.as(pid, { type: "pass" });
  d.gm({ type: "setParticipant", pid, condition: "absent", eligible: false, main: false, aid: false });
  assert.equal(d.view(pid).me.canAct, false);
  d.as(pid, { type: "resetParticipantRound", pid }, { expectError: true }); // players cannot
  d.gm({ type: "resetParticipantRound", pid, reason: "misclick" });
  const me = d.view(pid).me;
  assert.equal(me.readiness, "none"); assert.equal(me.condition, "active"); assert.equal(me.eligible, true);
  assert.equal(me.canAct, true); assert.equal(me.canAid, true);
  // and it is undoable
  d.gm({ type: "undo" });
  assert.equal(d.view(pid).me.canAct, false);
});
