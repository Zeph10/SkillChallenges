# Changelog

## 1.1.2 — taking back a pass

- GM board: the ⋯ menu next to each character has **Reset to start of round**. It clears a pass and puts the character back to active and eligible, with their action and Aid available for this round. Results already rolled stand. It can be undone.
- Player board: after passing, players see an **Undo pass** button so they can act this round after all.

## 1.1.1 — board fixes

- GM inbox: a save die already reserved on another pending save is no longer offered again (clicking it failed with "That die is not available").
- Player board: if someone else already attempted an action this round, clicking Attempt now says so instead of doing nothing, and the board refreshes.

## 1.1.0 — conditions, openings, switches, save dice

All four are optional template features; existing templates work unchanged.

- **Per-character conditions** (`states` in the template): small counters such as Fragmentation, Hypnosis or Possession. They show as chips under each PC on the GM board (− / + to adjust, Undo to revert); each player sees their own (or the whole party's, per condition). Conditions can add Bane Dice automatically (optionally only on tagged actions, or once per round), limit who can take an action (`who`, e.g. `PC Isolated >= 1`), and appear in criteria (`Any PC …`, `No PC …`), so endings can decide themselves. New effect phrase: `Condition <name> +1 [to party]`, and any effect can take a guard: `… if PC Rod bearer >= 1`.
- **Round-opening saves and hazards** (`openings`): consequences that fire as a round opens, including round 1. Saves can change conditions on failure, on a failure by a margin, or on success. With `targets: "chosen"`, the GM picks who is hit in the inbox before saves are requested.
- **GM switch panel:** actions marked `lever` leave the action list and become one-click switches for the current round (click again to turn one off).
- **One-click save dice:** `Benefit N to party for saves named "Steadied"` creates save-only dice that appear as + buttons on every pending save card, for the GM and the player.

## 1.0.10

- **Tied endings:** when several endings fit and you choose, the board now shows each ending's GM note under its button (for example "Choose this only if nobody is Isolated"), so the deciding rule is in front of you.

## 1.0.9 — redesign

A black and orange, Apple-inspired interface. It follows Foundry's light or dark interface theme.

- **GM board:** one primary button that moves the challenge forward (Start, Begin rounds, Close round N, Archive), a round timeline (what is open in each round, ◆ deadlines, ✓ resolved), a guided **Next** banner, the party with plain-language status, this round's actions (or all rounds), and a **Needs you** inbox. Proposed approaches are accepted right on the card (scope, DCs, who learns it), with no dialogs.
- **Player board:** a **Your turn** card at the top with the one thing to do now and a big Roll button; status tiles for action, Aid and dice; a round timeline; "Help a friend" cards for Aid; approach pills; a labelled suggestion form.
- **Turn cues:** when something new needs a player (a roll, a save or a cost), their board comes forward, opening if it was closed, with a soft chime and a pulsing orange ring. Players can turn this off in the module settings ("Turn cues").
- **Start window, library, editor and chat cards** restyled to match.

## 1.0.8

Fixes from testing in a live Foundry 14.369 / dnd5e 6.1.2 world:

- The Skill Challenges toolbar button no longer uses the deprecated `onClick` (removed in Foundry 15).
- Recap and GM report buttons now confirm what they did, and the journal buttons open the new journal.
- Recaps: waived, expired or superseded consequences no longer appear in the player recap and are marked as such in the GM report; "Untouched boons" only lists boons nobody attempted, and leaves out required ones (they are under Objectives).
- Player proposal form: every field is labelled, and only the fields that apply to the chosen kind are shown.
- Accepting a proposed approach is one dialog (scope, who learns it, DCs) instead of three pop-ups.
- Archive asks for confirmation.
- The module's windows are fully opaque, so other windows no longer show through busy boards.

## 1.0.7

Audit for the kinds of problems fixed in 1.0.3–1.0.6:

- The boards and start window no longer replace names Foundry's ApplicationV2 defines for itself: the static `instances` method (boards) and the static `TABS` setting (start window).
- Document and dice classes (ChatMessage, JournalEntry, Folder, Roll, ActiveEffect) are reached through `CONFIG` and Foundry's namespaces instead of bare globals.
- Tool checks for NPCs go back to dnd5e's own tool roll, which already handles actors without the tool.
- New tests click every button on the GM board, each player board and the pending list at ten stages of the Flooded Watchtower walkthrough (1,073 clicks), plus every button in the library, start window and all editor tabs (154 clicks), with dialogs answered with their defaults. Any thrown error or error notification fails the test.

## 1.0.6

- Fixed every per-action button (Attempt/Declare and Join group on player boards; Edit DCs, Reveal, Start group, Settle and narrative fallback on the GM board). They stored the action's ID in a `data-action` attribute that clashed with the button's own command, so the click lost track of which action it was for ("Cannot read properties of null (reading 'approaches')").
- New click-through test drives the real boards in a simulated browser.

## 1.0.5

- Includes the 1.0.4 player board fix (in 1.0.3 every player board failed to open, so no character could act).
- Editor and start-dialog tabs no longer use Foundry's built-in `tab` action name, which could swallow those clicks.
- Preview player view is labelled as a read-only preview, and its buttons say so instead of doing nothing silently.

## 1.0.4

- Fixed the player board (Preview player view, Play as…, and the players' own board) failing to open with "Cannot set property form": it assigned a property Foundry v14 applications only expose as read-only.

## 1.0.3

- Start dialog: participants are split into tabs (Player characters, GM's characters, NPCs) and nobody is ticked by default. NPCs include unlinked tokens on the viewed scene. Filter, tick-all and clear buttons; the start buttons stay disabled until someone is included.
- Fixed starting a challenge: participants are built without relying on the bare `TokenDocument` global, templates are normalized before a run is created, and any failure is now reported in a notification instead of stopping silently.
- GM board: **Play as…** opens the live player board for any participant so the GM can declare, aid and roll for GM-run PCs and NPCs.
- NPC tool checks fall back to an ability check with the same ability when the NPC has no tool entry.

## 1.0.2
- Removed the "maximum" compatibility caps (core "14" and dnd5e "6"). Foundry compares versions part by part, so 14.369 could read as newer than "14" and 6.0.6 as newer than "6", marking the module unavailable and switching it off.

## 1.0.1
- Declares Foundry 14.369 as the verified build (minimum stays 14.367, the dnd5e 6.0.6 minimum). The 14.369 release notes list no breaking changes and none of its fixes touch APIs this module uses. Still not run in a live world; see VERIFY.md.

## 1.0.0
- First release: rules engine, GM and player boards, editor, spreadsheet and JSON import/export, pending consequences, encrypted GM data, The Flooded Watchtower demo, four starter structures, Pursuit and Infiltration examples.
- Targeted at Foundry v14 (14.367+) and dnd5e 6.0.6. Automated tests only; not yet verified in a live world (see VERIFY.md).
