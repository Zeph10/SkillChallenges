/**
 * Starter structures (editable presets) and two GM-authored structures built with the same builder data.
 * None of these need code: they are ordinary templates with tracks, triggers, gates and prioritized endings.
 */

export const ELIMINATE_THREATS = {
  id: "preset-threats", name: "Eliminate the Threats", structure: { preset: "threats" },
  description: "Several dangers are live at once. Choose which one can safely wait.",
  rounds: { count: 3 },
  preparations: [],
  actions: [
    { id: "threat-a", name: "First threat", category: "threat", required: true, rounds: "all", deadline: 3, approaches: [{ id: "ath", kind: "skill", key: "ath", abilities: ["str"] }],
      unresolved: { effects: [{ type: "consequence", ref: "timeout" }] } },
    { id: "threat-b", name: "Second threat", category: "threat", required: true, rounds: "all", deadline: 3, stages: 2,
      approaches: [{ id: "arc", kind: "skill", key: "arc", abilities: ["int"] }],
      outcomes: { partial: { text: "It weakens.", effects: [{ type: "stage" }] }, success: { text: "One stage down.", effects: [{ type: "stage" }] } },
      unresolved: { effects: [{ type: "consequence", ref: "timeout" }] } }
  ],
  consequences: [{ id: "timeout", name: "Timeout cost", targets: "party", timing: "immediate", playerText: "The threats you left running catch up with you.", damage: { formula: "1d6", type: "force" } }],
  endings: [
    { id: "win", name: "Every threat is handled", kind: "victory", priority: 20, when: { allRequiredResolved: true } },
    { id: "timeout", name: "Out of time", kind: "failure", priority: 10, when: { finalRoundClosing: true } }
  ]
};

export const BYPASS_OBSTACLES = {
  id: "preset-obstacles", name: "Bypass the Obstacles", structure: { preset: "obstacles" },
  description: "Get through. Every round you spend makes the next gate costlier.",
  rounds: { count: 3 },
  tracks: [{ id: "danger", name: "Danger", min: 0, max: 5, start: 0, visibility: "public" }],
  actions: [
    { id: "gate", name: "Main gate", category: "obstacle", required: true, passable: false, rounds: [1], deadline: 1, approaches: [{ id: "ath", kind: "skill", key: "ath", abilities: ["str"] }, { id: "thief", kind: "tool", key: "thief", abilities: ["dex"] }] },
    { id: "wall", name: "Crumbling wall", category: "obstacle", required: true, passable: true, rounds: [2], deadline: 2, approaches: [{ id: "acr", kind: "skill", key: "acr", abilities: ["dex"] }],
      unresolved: { effects: [{ type: "track", track: "danger", delta: 1 }] } }
  ],
  triggers: [{ id: "rising", name: "Danger rises", round: "each", repeat: "perRound", when: { track: "danger", op: "<", value: 5 }, effects: [{ type: "track", track: "danger", delta: 1 }], visibility: "public" }],
  fallbacks: [{ id: "climb", name: "Climb around at a cost", cost: { label: "Party takes a risk", resource: { key: "supply", delta: -1 } }, effects: [{ type: "resolve", target: "gate" }] }],
  resources: { supply: 1 },
  endings: [
    { id: "through", name: "Through", kind: "victory", priority: 20, when: { allRequiredResolved: true } },
    { id: "stuck", name: "Turned back", kind: "failure", priority: 10, when: { finalRoundClosing: true } }
  ]
};

export const FIND_ITEM = {
  id: "preset-find", name: "Find the Item", structure: { preset: "find" },
  description: "Follow different leads until you have enough to find it.",
  rounds: { count: 4 },
  tracks: [{ id: "search", name: "Search", min: 0, max: 12, start: 0, visibility: "public", objective: 10 }],
  preparations: [
    { id: "prep-rumor", name: "Ask around", approaches: [{ id: "per", kind: "skill", key: "per", abilities: ["cha"] }],
      outcomes: { success: { text: "Someone mentions the cellars.", effects: [{ type: "unlock", target: "lead-cellar" }] } } }
  ],
  actions: [
    { id: "lead-records", name: "Search the records (steady)", category: "boon", required: false, rounds: "all", approaches: [{ id: "inv", kind: "skill", key: "inv", abilities: ["int"] }],
      outcomes: { failure: { effects: [] }, partial: { effects: [{ type: "track", track: "search", delta: 1 }] }, success: { effects: [{ type: "track", track: "search", delta: 2 }] } } },
    { id: "lead-cellar", name: "Dig in the cellar (risky)", category: "boon", required: false, rounds: "all", startsLocked: true, approaches: [{ id: "ath", kind: "skill", key: "ath", abilities: ["str"] }],
      outcomes: { failure: { effects: [{ type: "track", track: "search", delta: -2 }] }, partial: { effects: [{ type: "track", track: "search", delta: 2 }] }, success: { effects: [{ type: "track", track: "search", delta: 4 }] } } }
  ],
  endings: [
    { id: "found", name: "Found it", kind: "victory", priority: 20, when: { track: "search", op: ">=", value: 10 } },
    { id: "lost", name: "The trail goes cold", kind: "failure", priority: 10, when: { finalRoundClosing: true } }
  ]
};

export const ENDURE = {
  id: "preset-endure", name: "Endure the Environment", structure: { preset: "endure" },
  description: "Survive until the storm passes. How you come out depends on what you secured.",
  rounds: { count: 3 },
  actions: [
    { id: "shelter", name: "Build a shelter", category: "boon", required: false, rounds: "all", approaches: [{ id: "sur", kind: "skill", key: "sur", abilities: ["wis"] }],
      outcomes: { success: { effects: [{ type: "resolve" }, { type: "flag", key: "sheltered" }] } } }
  ],
  consequences: [{ id: "exposure", name: "Exposure", targets: "party", timing: "immediate", playerText: "DC 12 Constitution save or gain a level of exhaustion.", save: { ability: "con", dc: 12, onSuccess: "none" }, conditions: [{ status: "exhaustion" }] }],
  triggers: [{ id: "storm", name: "Storm pulse", round: "each", repeat: "perRound", when: { not: { flag: "sheltered" } }, effects: [{ type: "consequence", ref: "exposure" }] }],
  endings: [
    { id: "well", name: "Weathered it well", kind: "victory", priority: 20, when: { all: [{ finalRoundClosing: true }, { flag: "sheltered" }] } },
    { id: "survived", name: "Survived", kind: "neutral", priority: 10, when: { finalRoundClosing: true } }
  ]
};

/** GM-authored: a distance track with escape and capture at opposite ends. */
export const PURSUIT = {
  id: "pursuit", name: "Pursuit through the Lantern Market", structure: { preset: "custom", name: "Pursuit" },
  description: "The constables are on your heels. Put distance between you and them.",
  rounds: { count: 5 },
  tracks: [{ id: "distance", name: "Distance", min: 0, max: 6, start: 3, visibility: "public" }],
  actions: [
    { id: "sprint", name: "Sprint through the stalls", category: "boon", required: false, rounds: "all", approaches: [{ id: "ath", kind: "skill", key: "ath", abilities: ["str", "dex"] }],
      outcomes: { failure: { effects: [] }, partial: { effects: [{ type: "track", track: "distance", delta: 1 }] }, success: { text: "Clean breakaway.", effects: [{ type: "track", track: "distance", delta: 2 }] } } },
    { id: "crowd", name: "Vanish into the crowd", category: "boon", required: false, rounds: "all", approaches: [{ id: "ste", kind: "skill", key: "ste", abilities: ["dex"] }, { id: "dec", kind: "skill", key: "dec", abilities: ["cha"] }],
      outcomes: { failure: { effects: [] }, partial: { effects: [{ type: "track", track: "distance", delta: 1 }] }, success: { effects: [{ type: "track", track: "distance", delta: 2 }] } } },
    { id: "rooftops", name: "Take to the rooftops", category: "boon", required: false, rounds: "all", approaches: [{ id: "acr", kind: "skill", key: "acr", abilities: ["dex"] }],
      outcomes: { failure: { effects: [{ type: "track", track: "distance", delta: -1 }] }, partial: { effects: [{ type: "track", track: "distance", delta: 1 }] }, success: { effects: [{ type: "track", track: "distance", delta: 2 }] } } },
    { id: "shortcut", name: "Block the pursuer's shortcut", category: "threat", required: false, rounds: "all", persistent: true, approaches: [{ id: "ath", kind: "skill", key: "ath", abilities: ["str"] }, { id: "inv", kind: "skill", key: "inv", abilities: ["int"] }],
      outcomes: { failure: { effects: [] }, partial: { effects: [{ type: "resolve" }] }, success: { effects: [{ type: "resolve" }] } } }
  ],
  triggers: [{ id: "pursuer", name: "Pursuer closes in", round: "each", repeat: "perRound", priority: 10, when: { action: "shortcut", is: "unresolved" }, effects: [{ type: "track", track: "distance", delta: -1 }], visibility: "public" }],
  endings: [
    { id: "captured", name: "Captured", kind: "failure", priority: 30, when: { track: "distance", op: "<=", value: 0 }, playerText: "Hands close on your collars." },
    { id: "escaped", name: "Escaped", kind: "victory", priority: 20, when: { track: "distance", op: ">=", value: 6 }, playerText: "You lose them in the lantern smoke." },
    { id: "nightfall", name: "Lost in the night", kind: "neutral", priority: 5, when: { finalRoundClosing: true }, playerText: "Night falls and the chase breaks off." }
  ]
};

/** GM-authored: independent access and alarm tracks, so the party can succeed and still be discovered. */
export const INFILTRATION = {
  id: "infiltration", name: "Infiltrate the Counting House", structure: { preset: "custom", name: "Infiltration" },
  description: "Reach the ledger vault without raising the alarm.",
  rounds: { count: 4 },
  tracks: [
    { id: "access", name: "Access", min: 0, max: 5, start: 0, visibility: "public" },
    { id: "alarm", name: "Alarm", min: 0, max: 5, start: 0, visibility: "public" }
  ],
  actions: [
    { id: "doors", name: "Slip past the doors", category: "boon", required: false, rounds: "all", approaches: [{ id: "ste", kind: "skill", key: "ste", abilities: ["dex"] }, { id: "thief", kind: "tool", key: "thief", abilities: ["dex"] }],
      outcomes: { failure: { effects: [{ type: "track", track: "alarm", delta: 2 }] }, partial: { effects: [{ type: "track", track: "access", delta: 1 }, { type: "track", track: "alarm", delta: 1 }] }, success: { effects: [{ type: "track", track: "access", delta: 2 }] } } },
    { id: "bluff", name: "Bluff the clerk", category: "boon", required: false, rounds: "all", approaches: [{ id: "dec", kind: "skill", key: "dec", abilities: ["cha"] }],
      outcomes: { failure: { effects: [{ type: "track", track: "alarm", delta: 2 }] }, partial: { effects: [{ type: "track", track: "access", delta: 1 }, { type: "track", track: "alarm", delta: 1 }] }, success: { effects: [{ type: "track", track: "access", delta: 2 }] } } },
    { id: "ledger", name: "Search for the ledger", category: "boon", required: false, rounds: "all", approaches: [{ id: "inv", kind: "skill", key: "inv", abilities: ["int"] }],
      outcomes: { success: { effects: [{ type: "resolve" }, { type: "item", name: "The second ledger", to: "party" }] } } }
  ],
  endings: [
    { id: "seen", name: "In and out, but seen", kind: "neutral", priority: 40, when: { all: [{ track: "access", op: ">=", value: 5 }, { track: "alarm", op: ">=", value: 5 }] } },
    { id: "alarm", name: "The alarm is raised", kind: "failure", priority: 30, when: { track: "alarm", op: ">=", value: 5 } },
    { id: "vault", name: "Into the vault", kind: "victory", priority: 20, when: { track: "access", op: ">=", value: 5 } },
    { id: "time", name: "The shift changes", kind: "failure", priority: 10, when: { finalRoundClosing: true } },
    { id: "abort", name: "Abort and withdraw", kind: "retreat", retreat: true, priority: 0 }
  ]
};

export const STARTERS = { threats: ELIMINATE_THREATS, obstacles: BYPASS_OBSTACLES, find: FIND_ITEM, endure: ENDURE };
export const EXAMPLES = { pursuit: PURSUIT, infiltration: INFILTRATION };
