import { MODULE_ID } from "./constants.js";

export function registerSettings() {
  game.settings.register(MODULE_ID, "gmKey", {
    scope: "user", config: false, type: String, default: ""
  });
  game.settings.register(MODULE_ID, "keyFingerprint", {
    scope: "world", config: false, type: String, default: ""
  });
  game.settings.register(MODULE_ID, "encryptStorage", {
    name: "SKILLCHALLENGES.Settings.Encrypt.Name",
    hint: "SKILLCHALLENGES.Settings.Encrypt.Hint",
    scope: "world", config: true, type: Boolean, default: true, restricted: true
  });
  game.settings.register(MODULE_ID, "combatDefault", {
    name: "SKILLCHALLENGES.Settings.Combat.Name",
    hint: "SKILLCHALLENGES.Settings.Combat.Hint",
    scope: "world", config: true, type: String, default: "pause", restricted: true,
    choices: { pause: "SKILLCHALLENGES.Settings.Combat.Pause", alongside: "SKILLCHALLENGES.Settings.Combat.Alongside" }
  });
  game.settings.register(MODULE_ID, "cues", {
    name: "SKILLCHALLENGES.Settings.Cues.Name", hint: "SKILLCHALLENGES.Settings.Cues.Hint",
    scope: "client", config: true, type: Boolean, default: true
  });
  game.settings.register(MODULE_ID, "postResultCards", {
    name: "SKILLCHALLENGES.Settings.Cards.Name",
    hint: "SKILLCHALLENGES.Settings.Cards.Hint",
    scope: "world", config: true, type: Boolean, default: true, restricted: true
  });
}
