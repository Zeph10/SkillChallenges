/**
 * English labels for dnd5e 6.0.6 skill, tool and ability keys (from CONFIG.DND5E). The Foundry layer passes the
 * live, localized labels too; the importer accepts keys, English labels and localized labels.
 */
export const SKILLS = {
  acr: "Acrobatics", ani: "Animal Handling", arc: "Arcana", ath: "Athletics", dec: "Deception", his: "History",
  ins: "Insight", itm: "Intimidation", inv: "Investigation", med: "Medicine", nat: "Nature", prc: "Perception",
  prf: "Performance", per: "Persuasion", rel: "Religion", slt: "Sleight of Hand", ste: "Stealth", sur: "Survival"
};

export const SKILL_ABILITY = {
  acr: "dex", ani: "wis", arc: "int", ath: "str", dec: "cha", his: "int", ins: "wis", itm: "cha", inv: "int",
  med: "wis", nat: "int", prc: "wis", prf: "cha", per: "cha", rel: "int", slt: "dex", ste: "dex", sur: "wis"
};

export const TOOLS = {
  alchemist: "Alchemist's Supplies", bagpipes: "Bagpipes", brewer: "Brewer's Supplies", calligrapher: "Calligrapher's Supplies",
  card: "Playing Cards", carpenter: "Carpenter's Tools", cartographer: "Cartographer's Tools", chess: "Chess Set",
  cobbler: "Cobbler's Tools", cook: "Cook's Utensils", dice: "Dice Set", disg: "Disguise Kit", drum: "Drum",
  dulcimer: "Dulcimer", flute: "Flute", forg: "Forgery Kit", glassblower: "Glassblower's Tools", herb: "Herbalism Kit",
  horn: "Horn", jeweler: "Jeweler's Tools", leatherworker: "Leatherworker's Tools", lute: "Lute", lyre: "Lyre",
  mason: "Mason's Tools", navg: "Navigator's Tools", painter: "Painter's Supplies", panflute: "Pan Flute",
  pois: "Poisoner's Kit", potter: "Potter's Tools", shawm: "Shawm", smith: "Smith's Tools", thief: "Thieves' Tools",
  tinker: "Tinker's Tools", viol: "Viol", weaver: "Weaver's Tools", woodcarver: "Woodcarver's Tools"
};

export const TOOL_ABILITY = {
  alchemist: "int", bagpipes: "cha", brewer: "int", calligrapher: "dex", card: "wis", carpenter: "str", cartographer: "wis",
  chess: "wis", cobbler: "dex", cook: "wis", dice: "wis", disg: "cha", drum: "cha", dulcimer: "cha", flute: "cha", forg: "dex",
  glassblower: "int", herb: "int", horn: "cha", jeweler: "int", leatherworker: "dex", lute: "cha", lyre: "cha", mason: "str",
  navg: "wis", painter: "wis", panflute: "cha", pois: "int", potter: "int", shawm: "cha", smith: "str", thief: "dex",
  tinker: "dex", viol: "cha", weaver: "dex", woodcarver: "dex"
};

export const ABILITY_LABELS = { str: "Strength", dex: "Dexterity", con: "Constitution", int: "Intelligence", wis: "Wisdom", cha: "Charisma" };
export const ABILITY_SHORT = { str: "STR", dex: "DEX", con: "CON", int: "INT", wis: "WIS", cha: "CHA" };

export function defaultLabels() {
  return { skills: { ...SKILLS }, tools: { ...TOOLS }, abilities: { ...ABILITY_LABELS } };
}

export function nativeAbility(ap) {
  if (ap.kind === "ability") return ap.key;
  if (ap.kind === "skill") return SKILL_ABILITY[ap.key] ?? "int";
  return TOOL_ABILITY[ap.key] ?? "int";
}
