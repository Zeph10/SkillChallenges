# Skill Challenges (Foundry VTT · dnd5e)

Skill challenges and montages for D&D 5e in Foundry VTT. You prepare challenges ahead of time, improvise rulings during play, and the consequences carry into later scenes and combats. The rhythm is inspired by Draw Steel montages; all text and the example are original.

- **Targeted:** Foundry VTT v14 (minimum build 14.367, declared verified for 14.369) with dnd5e 6.0.6. The module was written against the v14 API documentation and the tagged dnd5e 6.0.6 source.
- **Tested:** the rules engine, spreadsheet importer, JSON round trip, encryption, authority pipeline and every interface render have automated tests run in Node.js 22 (`npm test`, 53 tests, all passing). **None of it has been run in a live Foundry world yet.** Follow `VERIFY.md` for the short in-world check before relying on it at the table. The 14.369 "verified" entry in `module.json` means it was checked against that release's notes, not run in it.

## Install (The Forge or any Foundry host)

1. In Foundry's setup screen (on The Forge: *Bazaar → Manage → Install module from manifest*), paste:
   `https://github.com/Zeph10/SkillChallenges/releases/latest/download/module.json`
2. Enable **Skill Challenges** in your dnd5e world.
3. As the GM, press **Shift+K** (or use the mountain icon in the token controls, or *Game Settings → Skill Challenges*) to open the library.

To install from the ZIP instead, unzip `skill-challenges.zip` into `Data/modules/skill-challenges/` (module.json at that folder's root).

## What a session looks like

1. **Library → New → The Flooded Watchtower** (or a starter structure). Edit it, or import a spreadsheet.
2. **Start…** → tick the participating PCs → **Preview player view** shows exactly what a player will see → **Start now**.
3. Each player's board opens. They can see the situation, what they can attempt, what they know, who can still act or Aid, and their remaining allowances.
4. A player picks an action and an approach (their best permitted ability is preselected), and others can offer Aid. When the player clicks **Roll**, everything declared so far is frozen and the normal dnd5e roll dialog runs. A chat card then shows the arithmetic to whoever is allowed to see it.
5. The GM board lists every request waiting for a ruling: contested claims, proposals (including spells like *Knock*), party costs, saves, consequences to apply, and tied endings. **Preview round close** shows what will fire before you confirm.
6. Consequences meant for later appear in **Pending consequences**. When a suitable combat starts you are prompted to bind them to it, review them and apply them, one time only.

## Rules in brief

- **Phases.** Optional preparation (one check and one Aid per PC). Then numbered rounds: each PC gets one main action and one Aid per round, tracked separately. Aid refreshes once on entering each round. A consequences phase can follow a round. Resolution ends the run. Only the GM closes a phase or round. Pass means ready for closure; Wait means the PC still intends to act. Unused actions are discarded at round close.
- **Locks.** Each action ID can be attempted once per round, whatever skill is used. Two claims on the same action go to the GM together, and nothing is spent until the GM chooses the lead.
- **Tiers.** DC lower bounds are inclusive and ascending; the lowest enabled tier is the fallback. Blank DCs inherit from the approach, then the action, then the challenge; an explicit 0 is a real value. Five tiers add catastrophic and exceptional results. The editor previews every band, including boundary totals.
- **Aid.** Matching Aid adds a full d4 when both lead and helper are proficient (expertise counts) in the approach the lead rolls. Alternative Aid adds ceil(d4/2), so faces 1–4 give 1, 1, 2, 2. It applies when the lead is proficient and the helper is proficient, or has qualifying half proficiency, in another listed approach. Half proficiency never upgrades matching Aid, and a flat bonus never counts. The GM can veto help that isn't feasible in the fiction.
- **Benefit and Bane dice** (d4) are rolled by the GM's client after the native d20, added exactly once and shown face by face. Caps start unlimited and can be set per check, including 0. If two checks request the last party die, the GM decides which gets it. Unused dice expire at resolution unless carried forward. Only an explicit party long rest (GM board) expires temporary awards; a single sheet rest does not.
- **Endings.** Checked against current values when the GM closes a round, after the remaining PCs act and the due round-close effects apply. The highest priority wins, and ties pause for the GM to choose. If a victory and a deadline ending both match at the same boundary, the one with the higher authored priority wins. In the demo the ferry (20) beats overland (10).
- **Blocked rounds.** An unresolved impassable obstacle holds the round open. The GM sees why it blocks, who still has actions, and the available rulings: authored fallbacks (previewed with their cost before you apply them), narrative passage, or a failure ending. Deadline penalties fire only at a committed round close. Running out of actions, opening the fallback dialog or previewing never fires them.

## Privacy model

Visibility is part of the game state. Each player client receives only a projection for the PCs it owns, sent point to point with `User#query`; nothing is broadcast. The GM's *Player view* uses the same projection. Hidden DCs, approaches, clues and consequences never appear in projections, chat cards, tooltips, recaps or proposal replies. A correct guess at a hidden approach gets the same neutral acknowledgment as a wrong one.

Foundry sends every world document to every connected client, so the stored library and runs (GM-only journal entries) are **encrypted with AES-GCM**. The key lives in each GM's user-scoped setting, and other GMs receive it automatically when you're both online. **Back up the key** from the library (*Back up GM key*). Without it, encrypted challenges can't be opened on a new GM account. Two limits apply. I could not verify offline whether Foundry withholds other users' user-scoped settings from players; if it doesn't, a determined player could find the key. And the optional *GM journal* report is an ordinary Foundry journal, so the in-module report and its download are the private copies.

## Authoring

- **In Foundry:** the editor works on one card per action: Add exception for per-approach DCs, Duplicate, inherited DCs shown as placeholders, and live validation. Effects and conditions are short phrases, for example `Resolve; Flag beaconLit = false`, `Track Search +2`, `Reveal DC Force the iron grille / Athletics / Success to self`, `Cost Icy surge => Resolve`, `Final round`. The *Advanced* tab exposes the full JSON for things the forms don't cover, such as buff payloads.
- **Spreadsheet:** `spreadsheets/skill-challenges-blank.xlsx` has dropdowns and instructions. `flooded-watchtower.xlsx` is the shipped demo exported from the same schema, and `six-action-example.xlsx` is a six-action challenge with two exceptional outcomes. Ordinary actions go one per row on *Actions*. The optional sheets (Effects, Consequences, Tracks, Triggers, Endings, Fallbacks, Clues) refer to actions by name, and IDs are generated for you. Imports are all-or-nothing, with errors listed by sheet, row and field. Reimporting previews additions, edits, renames and removals, asks you to match ambiguous rows, and refuses merges that would leave dangling references. Cells are read as data only.
- **JSON:** versioned export and import that preserves custom structures, deferred effects, IDs and reveal settings. If an unrelated template uses the same ID, you're offered a copy or an explicit replacement.

The included structures are *Eliminate the Threats*, *Bypass the Obstacles*, *Find the Item* and *Endure the Environment*, plus two GM-authored examples built with the same data: **Pursuit** (one distance track: start 3, capture at 0, escape at 6) and **Infiltration** (independent access and alarm tracks).

## Consequences that persist

Each earned consequence becomes an *occurrence* with a unique ID, a snapshot of its targets, and one delivery record per target or spawned creature. Nothing changes HP, effects or combat until the GM confirms. Damage goes through dnd5e's `applyDamage`, so resistance and immunity apply, and a marker is written inside the same actor update. Spawned tokens carry their occurrence and slot. After an interruption the module reconciles against those markers, so a second click, a second GM or a reopened board can't duplicate anything. A missing marker goes to the GM; the module never guesses.

## Development

```
npm install      # dev-only: exceljs (workbook builder), xlsx (tests)
npm test         # 53 tests
node tools/build-workbooks.mjs && node tools/build-examples.mjs
```

`skill-challenges/scripts/core` is the pure rules engine (no Foundry globals). `scripts/foundry` is the dnd5e/Foundry adapter, and `scripts/apps` holds the ApplicationV2 interfaces. The bundled SheetJS build (`scripts/vendor/xlsx.mini.min.js`, Apache-2.0, license included) reads and writes workbooks in the browser.

License: MIT (module code). SheetJS Community Edition: Apache-2.0.
