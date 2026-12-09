/**
 * The Flooded Watchtower: the shipped demo and the acceptance fixture.
 * All text is original. DCs follow the acceptance script exactly.
 */
export const WATCHTOWER = {
  id: "flooded-watchtower",
  name: "The Flooded Watchtower",
  description: "Storm water has swallowed the lower floors of the old harbor watchtower. You need to reach the signal mast at the top before the tide finishes the job, and someone on the far shore is watching the beacon.",
  gmNotes: "Three rounds. The beacon and the courtyard scouts are independent of the ferry/overland endings.",
  structure: { preset: "obstacles" },
  defaults: {
    dcs: { partial: 12, success: 15 },
    visibility: { dc: "hidden", tierName: "public", effects: "public" }
  },
  rounds: { count: 3 },
  phases: {
    preparation: { enabled: true, text: "Before you wade in, there is a moment to study the tower." },
    roundText: {
      1: "Round 1: the flooded entrance. An iron grille bars the stair, the beacon above is burning, and a cache of climbing gear is wedged in the rafters.",
      2: "Round 2: the flooded gallery. A section of ceiling is groaning; the current is getting stronger.",
      3: "Round 3: the mast. Raise the signal flag before the tower gives way."
    },
    resolution: { text: "The tower is behind you." }
  },
  resources: { supply: 1 },
  flags: { beaconLit: true },
  preparations: [
    {
      id: "prep-tide",
      name: "Study the tide marks",
      description: "Old water lines on the stone show how hard the grille has been pushed before.",
      approaches: [
        { id: "investigation", kind: "skill", key: "inv", abilities: ["int"] },
        { id: "nature", kind: "skill", key: "nat", abilities: ["int"] }
      ],
      outcomes: {
        failure: { text: "The marks are a muddle of storms." },
        partial: { text: "You get a rough sense of how stubborn the grille is.", effects: [{ type: "reveal", key: "dc:grille:athletics:partial", to: "self" }] },
        success: { text: "You can tell exactly how much force the grille will take.", effects: [{ type: "reveal", key: "dc:grille:athletics:success", to: "self" }] }
      }
    },
    {
      id: "prep-wall",
      name: "Scout the wall",
      description: "Circle the outside of the tower looking for another way in.",
      approaches: [
        { id: "perception", kind: "skill", key: "prc", abilities: ["wis"] },
        { id: "survival", kind: "skill", key: "sur", abilities: ["wis"] }
      ],
      outcomes: {
        failure: { text: "Nothing but barnacles." },
        partial: { text: "You notice the grille's hinges are old." },
        success: { text: "The grille's lock is a simple ward. A good set of picks would make short work of it.", effects: [{ type: "reveal", key: "approach:grille:thieves-tools", to: "self" }] }
      }
    }
  ],
  actions: [
    {
      id: "grille",
      name: "Force the iron grille",
      category: "obstacle",
      description: "A rusted iron grille blocks the only stair up.",
      rounds: [1], deadline: 1, required: true, passable: false,
      approaches: [
        { id: "athletics", kind: "skill", key: "ath", abilities: ["str", "con"], dcs: { partial: 12, success: 16 } },
        { id: "thieves-tools", kind: "tool", key: "thief", abilities: ["dex"], dcs: { partial: 12, success: 14 }, hidden: true }
      ],
      outcomes: {
        failure: { text: "The grille does not budge." },
        partial: {
          text: "The grille shrieks open, and the trapped flood surges over you.",
          effects: [{ type: "cost", mandatory: true, who: "lead", label: "Icy surge", consequence: "grille-chill", then: [{ type: "resolve" }] }]
        },
        success: { text: "The grille swings open.", effects: [{ type: "resolve" }] }
      }
    },
    {
      id: "beacon",
      name: "Douse the beacon",
      category: "threat",
      description: "A signal fire burns on the parapet. Someone could be watching it.",
      rounds: [1], deadline: 1, required: false,
      approaches: [
        { id: "athletics", kind: "skill", key: "ath", abilities: ["str"] },
        { id: "sleight-of-hand", kind: "skill", key: "slt", abilities: ["dex"] },
        { id: "survival", kind: "skill", key: "sur", abilities: ["wis"] }
      ],
      outcomes: {
        failure: { text: "The fire keeps burning." },
        partial: { text: "You smother it, scorching your hands.", effects: [{ type: "cost", mandatory: true, who: "lead", label: "Scorched hands", consequence: "beacon-burn", then: [{ type: "resolve" }, { type: "flag", key: "beaconLit", value: false }] }] },
        success: { text: "The beacon dies in a hiss of steam.", effects: [{ type: "resolve" }, { type: "flag", key: "beaconLit", value: false }] }
      },
      unresolved: { text: "The beacon still burns.", visibility: "gm", effects: [{ type: "consequence", ref: "courtyard-scouts" }] }
    },
    {
      id: "gear",
      name: "Reach the climbing gear",
      category: "boon",
      description: "A cache of dry climbing gear hangs from the rafters.",
      rounds: [1], deadline: 1, required: false,
      approaches: [
        { id: "perception", kind: "skill", key: "prc", abilities: ["wis"] },
        { id: "acrobatics", kind: "skill", key: "acr", abilities: ["dex"] }
      ],
      outcomes: {
        failure: { text: "It's out of reach." },
        partial: { text: "You snag a coil of rope before the rest falls into the water.", effects: [{ type: "resolve" }, { type: "benefit", count: 1, to: "self" }] },
        success: { text: "You haul down the whole cache, dry and intact.", effects: [{ type: "resolve" }, { type: "item", name: "Dry climbing gear", to: "party" }] }
      }
    },
    {
      id: "rope",
      name: "Secure a rope across the gallery",
      category: "obstacle",
      description: "The gallery floor is gone. A rope line would get everyone across.",
      rounds: [2], deadline: 2, required: true, passable: true,
      approaches: [
        { id: "athletics", kind: "skill", key: "ath", abilities: ["str"] },
        { id: "weavers-tools", kind: "tool", key: "weaver", abilities: ["dex"] }
      ],
      outcomes: {
        failure: { text: "The line slips." },
        partial: { text: "The line holds, but it tears your palms.", effects: [{ type: "cost", mandatory: true, who: "lead", label: "Rope burn", consequence: "rope-burn", then: [{ type: "resolve" }] }] },
        success: { text: "The rope is taut and secure.", effects: [{ type: "resolve" }] }
      },
      unresolved: { text: "Without a line, everyone wades the gallery.", visibility: "public", effects: [{ type: "consequence", ref: "gallery-wade" }] }
    },
    {
      id: "lookout",
      name: "Rescue the stranded lookout",
      category: "boon",
      description: "A lookout clings to a beam above the current.",
      rounds: [2], deadline: 2, required: false,
      approaches: [
        { id: "athletics", kind: "skill", key: "ath", abilities: ["str"] },
        { id: "persuasion", kind: "skill", key: "per", abilities: ["cha"] },
        { id: "medicine", kind: "skill", key: "med", abilities: ["wis"] }
      ],
      outcomes: {
        failure: { text: "He won't let go of the beam." },
        partial: { text: "You get him down, bruised and shaking.", effects: [{ type: "resolve" }, { type: "flag", key: "lookoutRescued" }] },
        success: { text: "You bring the lookout safely to the gallery stairs.", effects: [{ type: "resolve" }, { type: "flag", key: "lookoutRescued" }] }
      }
    },
    {
      id: "chart",
      name: "Salvage the harbor chart",
      category: "boon",
      description: "A chart case floats in the gallery, already taking on water.",
      rounds: [2], deadline: 2, required: false,
      approaches: [
        { id: "investigation", kind: "skill", key: "inv", abilities: ["int"] },
        { id: "sleight-of-hand", kind: "skill", key: "slt", abilities: ["dex"] },
        { id: "cartographers-tools", kind: "tool", key: "cartographer", abilities: ["int"] }
      ],
      outcomes: {
        failure: { text: "The case opens and the chart dissolves in the water.", effects: [{ type: "expire", target: "chart" }, { type: "flag", key: "chartLost" }] },
        partial: { text: "You save a water-stained half of the chart.", effects: [{ type: "resolve" }, { type: "item", name: "Water-stained chart", to: "party" }] },
        success: { text: "You save the chart, dry inside its case.", effects: [{ type: "resolve" }, { type: "item", name: "Harbor chart", to: "party" }] }
      }
    },
    {
      id: "current",
      name: "Divert the current",
      category: "threat",
      description: "Water is pouring through a breach. Blocking it would calm the gallery.",
      rounds: [2], deadline: 2, required: false,
      approaches: [
        { id: "athletics", kind: "skill", key: "ath", abilities: ["str"] },
        { id: "nature", kind: "skill", key: "nat", abilities: ["int"] },
        { id: "survival", kind: "skill", key: "sur", abilities: ["wis"] }
      ],
      outcomes: {
        failure: { text: "The breach widens." },
        partial: { text: "You slow the flood, but you're soaked to the bone.", effects: [{ type: "cost", mandatory: true, who: "lead", label: "Soaked", consequence: "current-soak", then: [{ type: "resolve" }] }] },
        success: { text: "Timbers wedged into the breach turn the flood aside.", effects: [{ type: "resolve" }] }
      },
      unresolved: { text: "The freezing current batters everyone in the gallery.", visibility: "public", effects: [{ type: "consequence", ref: "gallery-exposure" }] }
    },
    {
      id: "flag",
      name: "Raise the signal flag",
      category: "boon",
      description: "Raise the ferry flag on the mast.",
      rounds: [3], deadline: 3, required: true,
      dcs: { partial: 12, success: 15 },
      approaches: [
        { id: "athletics", kind: "skill", key: "ath", abilities: ["str"] },
        { id: "acrobatics", kind: "skill", key: "acr", abilities: ["dex"] }
      ],
      outcomes: {
        failure: { text: "The halyard jams." },
        partial: { text: "The flag goes up, but the dry gear goes over the side.", effects: [{ type: "resolve" }, { type: "flag", key: "flagRaised" }, { type: "loseItem", name: "Dry climbing gear" }] },
        success: { text: "The flag snaps open in the wind.", effects: [{ type: "resolve" }, { type: "flag", key: "flagRaised" }] }
      }
    },
    {
      id: "mast",
      name: "Stabilize the mast",
      category: "boon",
      description: "The mast is swaying in its socket.",
      rounds: [3], deadline: 3, required: false,
      approaches: [
        { id: "athletics", kind: "skill", key: "ath", abilities: ["str"] },
        { id: "carpenters-tools", kind: "tool", key: "carpenter", abilities: ["str", "dex"] }
      ],
      outcomes: {
        failure: { text: "The mast keeps swaying." },
        partial: { text: "It steadies a little.", effects: [{ type: "resolve" }, { type: "benefit", count: 1, to: "party" }] },
        success: { text: "The mast is rock steady.", effects: [{ type: "resolve" }, { type: "advantage", to: "party", scope: { actionId: "flag" } }] }
      }
    },
    {
      id: "lantern",
      name: "Clear the lantern",
      category: "boon",
      description: "The old lantern is choked with weed.",
      rounds: [3], deadline: 3, required: false,
      approaches: [
        { id: "sleight-of-hand", kind: "skill", key: "slt", abilities: ["dex"] },
        { id: "tinkers-tools", kind: "tool", key: "tinker", abilities: ["dex", "int"] }
      ],
      outcomes: {
        failure: { text: "The weed won't come loose." },
        partial: { text: "It sputters into a weak glow." , effects: [{ type: "resolve" }] },
        success: { text: "The lantern blazes, lighting the mast.", effects: [{ type: "resolve" }, { type: "benefit", count: 1, to: "party" }] }
      }
    },
    {
      id: "treat",
      name: "Treat the lookout",
      category: "boon",
      description: "The rescued lookout is shivering badly.",
      rounds: [3], deadline: 3, required: false,
      when: { flag: "lookoutRescued" },
      approaches: [
        { id: "medicine", kind: "skill", key: "med", abilities: ["wis"] },
        { id: "herbalism-kit", kind: "tool", key: "herb", abilities: ["int", "wis"] }
      ],
      outcomes: {
        failure: { text: "He is still shivering." },
        partial: { text: "He stops shivering.", effects: [{ type: "resolve" }] },
        success: { text: "He is warm and alert.", effects: [{ type: "resolve" }, { type: "flag", key: "lookoutStable" }] }
      }
    }
  ],
  consequences: [
    { id: "grille-chill", name: "Icy surge", targets: "lead", timing: "immediate", visibility: "public", playerText: "Icy floodwater: DC 12 Constitution save or take 1d6 cold damage.", save: { ability: "con", dc: 12, onSuccess: "none" }, damage: { formula: "1d6", type: "cold" } },
    { id: "beacon-burn", name: "Scorched hands", targets: "lead", timing: "immediate", visibility: "public", playerText: "DC 12 Dexterity save; 1d4 fire damage, half on a success.", save: { ability: "dex", dc: 12, onSuccess: "half" }, damage: { formula: "1d4", type: "fire" } },
    { id: "courtyard-scouts", name: "Scouts alerted", targets: "encounter", timing: "encounter", encounter: "Courtyard ambush", visibility: "gm", gmText: "The lit beacon alerted two scouts. Add them to the courtyard ambush, once.", enemies: { actorName: "Scout", actorUuid: null, count: 2 }, repeat: "once" },
    { id: "rope-burn", name: "Rope burn", targets: "lead", timing: "immediate", visibility: "public", playerText: "1d4 slashing damage.", damage: { formula: "1d4", type: "slashing" } },
    { id: "gallery-wade", name: "Wading the gallery", targets: "party", timing: "immediate", visibility: "public", playerText: "Everyone wades: DC 12 Strength save, 1d6 bludgeoning, half on a success.", save: { ability: "str", dc: 12, onSuccess: "half" }, damage: { formula: "1d6", type: "bludgeoning", shared: true } },
    { id: "gallery-exposure", name: "Freezing current", targets: "party", timing: "immediate", visibility: "public", playerText: "Everyone in the gallery: DC 12 Constitution save, 1d4 cold, half on a success.", save: { ability: "con", dc: 12, onSuccess: "half" }, damage: { formula: "1d4", type: "cold", shared: true } },
    { id: "current-soak", name: "Soaked", targets: "lead", timing: "immediate", visibility: "public", playerText: "1d4 cold damage.", damage: { formula: "1d4", type: "cold" } },
    { id: "culvert-chill", name: "Cold culvert", targets: "party", timing: "immediate", visibility: "public", playerText: "Everyone wading the culvert: DC 12 Constitution save or take 1d6 cold damage.", save: { ability: "con", dc: 12, onSuccess: "none" }, damage: { formula: "1d6", type: "cold", shared: true } }
  ],
  fallbacks: [
    {
      id: "culvert-douse",
      name: "Flooded culvert: sacrifice a supply to douse the beacon",
      gmText: "The party floods the beacon's brazier with a supply cask on the way through the culvert.",
      cost: { label: "Sacrifice one party supply", resource: { key: "supply", delta: -1 }, who: "party" },
      effects: [{ type: "resolve", target: "grille" }, { type: "resolve", target: "beacon" }, { type: "flag", key: "beaconLit", value: false }]
    },
    {
      id: "culvert-wade",
      name: "Flooded culvert: wade through the cold water (the beacon stays lit)",
      gmText: "The party swims the culvert under the grille.",
      cost: { label: "Everyone wades the cold culvert", consequence: "culvert-chill", who: "party" },
      effects: [{ type: "resolve", target: "grille" }]
    }
  ],
  endings: [
    {
      id: "ferry", name: "The ferry comes", kind: "victory", priority: 20,
      when: { flag: "flagRaised" },
      playerText: "The ferry answers your flag and carries you across the bay.",
      variants: [{ when: { flag: "lookoutRescued" }, playerText: "The lookout you rescued can testify at the dock.", visibility: "public" }]
    },
    {
      id: "overland", name: "Overland escape", kind: "failure", priority: 10,
      when: { finalRoundClosing: true },
      playerText: "With the flag still down, you escape overland and lose most of a day."
    },
    { id: "retreat", name: "Fall back from the tower", kind: "retreat", retreat: true, priority: 0, playerText: "You retreat from the watchtower." }
  ]
};
