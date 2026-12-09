/**
 * The same ordinary challenge authored two ways: workbook rows (no IDs, no JSON) and the Foundry editor helpers.
 * Six actions, two of them with exceptional outcomes.
 */
import { normalizeTemplate } from "../../skill-challenges/scripts/core/schema.js";
import { addAction, setExceptional } from "../../skill-challenges/scripts/core/editor.js";

export const SIX_ACTION_ROWS = {
  Challenge: [
    { Field: "Name", Value: "The Smuggler's Stair" },
    { Field: "Description", Value: "Get the crates out of the warehouse before the tide turns." },
    { Field: "Rounds", Value: 3 },
    { Field: "Tiers", Value: "3" },
    { Field: "Partial DC", Value: 12 },
    { Field: "Success DC", Value: 15 },
    { Field: "Preparation", Value: "No" }
  ],
  Actions: [
    { Name: "Pick the warehouse lock", Type: "Obstacle", Rounds: "1", "Approach 1": "Thieves' Tools", "Success DC 1": 14, "Approach 2": "Sleight of Hand" },
    { Name: "Distract the patrol", Type: "Threat", Rounds: "1-2", "Approach 1": "Deception", "Approach 2": "Performance" },
    { Name: "Find the hidden ledger", Type: "Boon", Rounds: "all", "Approach 1": "Investigation", "Exceptional DC": 20, Exceptional: "You also find the harbormaster's seal." },
    { Name: "Climb the crates", Type: "Obstacle", Rounds: "2", "Approach 1": "Athletics", "Abilities 1": "STR/DEX" },
    { Name: "Read the harbor signals", Type: "Boon", Rounds: "2-3", "Approach 1": "Perception", "Exceptional DC": 19 },
    { Name: "Slip out through the tide gate", Type: "Obstacle", Rounds: "3", Deadline: 3, "Approach 1": "Stealth", "Approach 2": "Acrobatics" }
  ]
};

export function sixActionViaEditor() {
  const t = normalizeTemplate({ name: "The Smuggler's Stair", description: "Get the crates out of the warehouse before the tide turns.", rounds: { count: 3 } });
  t.phases.preparation.enabled = false;
  addAction(t, { name: "Pick the warehouse lock", category: "obstacle", rounds: [1], approaches: [{ kind: "tool", key: "thief", dcs: { success: 14 } }, { kind: "skill", key: "slt" }] });
  addAction(t, { name: "Distract the patrol", category: "threat", rounds: { from: 1, to: 2 }, approaches: [{ kind: "skill", key: "dec" }, { kind: "skill", key: "prf" }] });
  setExceptional(addAction(t, { name: "Find the hidden ledger", category: "boon", rounds: "all", approaches: [{ kind: "skill", key: "inv" }] }), 20, "You also find the harbormaster's seal.");
  addAction(t, { name: "Climb the crates", category: "obstacle", rounds: [2], approaches: [{ kind: "skill", key: "ath", abilities: ["str", "dex"] }] });
  setExceptional(addAction(t, { name: "Read the harbor signals", category: "boon", rounds: { from: 2, to: 3 }, approaches: [{ kind: "skill", key: "prc" }] }), 19);
  addAction(t, { name: "Slip out through the tide gate", category: "obstacle", rounds: [3], deadline: 3, approaches: [{ kind: "skill", key: "ste" }, { kind: "skill", key: "acr" }] });
  return t;
}
