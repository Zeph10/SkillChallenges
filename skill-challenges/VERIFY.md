# In-world verification (not yet run)

The automated tests (`npm test`) cover the rules engine, the importer, the authority pipeline and interface rendering, all in Node with stubs. **None of the steps below has been run in a live Foundry world.** Each one checks something only a real v14 + dnd5e 6.0.6 world can prove. Record pass or fail next to each step.

**Setup:** a dnd5e 6.0.6 world on Foundry 14.367 or later with three users: the GM, Player A (owns Elin and Corin) and Player B (owns Bram and Dara). Use two browsers or one private window per player. Give Bram proficiency in Athletics, Corin in Athletics and Investigation, Elin in Investigation and Weaver's Tools, and Dara in Perception and Thieves' Tools.

## A. Install and load (2 min)
1. Install from the manifest URL and enable the module. **Expect:** no console errors on load (F12) for the GM or either player.
2. As the GM, press Shift+K. **Expect:** the library opens, and the journal sidebar has a folder *Skill Challenges (GM data)* that players cannot see.
3. Create *The Flooded Watchtower*, then open the library entry in the journal as a raw document (F12 → `game.journal.contents`). **Expect:** the flag holds `alg: "AES-GCM"` and no readable text.

## B. Native rolls and Aid (GM + 2 players, 5 min)
4. Start the run with all four PCs. **Expect:** both players' boards open by themselves. Player A sees a character switcher (Elin/Corin).
5. Player A (Elin) attempts *Study the tide marks* with Investigation, and Player A (Corin) offers Aid. Elin clicks **Roll**. **Expect:** the dnd5e roll dialog opens with the ability selector locked, and the roll appears in chat. A *challenge card* follows, showing the native total, the Aid face and the final total.
6. Player B (Bram's) board, once the round starts: **Expect:** the grille's Athletics success DC is shown on Elin's board only, never on Bram's or Dara's.
7. GM: **Begin round 1**. Bram declares the grille with Athletics and Corin offers matching Aid; Bram rolls. **Expect:** the card shows full Aid. On a partial result, Bram's board shows a **Roll save** button for a DC 12 CON save.
8. Bram rolls the save natively. **Expect:** the GM queue shows *Icy surge — Review & apply* with named damage. Apply it. **Expect:** Bram's HP drops once (resistance and immunity respected), and Bram's actor has the flag `flags.skill-challenges.deliveries.*`. Click Apply again: nothing changes.

## C. Privacy (3 min)
9. Player B (Dara) proposes Thieves' Tools on the grille, and Player B (Bram) proposes Sleight of Hand. **Expect:** both see the same *Sent to the GM*. Only the GM queue shows *matches hidden approach*.
10. Make a **blind** check (editor: *Roll visibility = Blind* on an action). **Expect:** Player A's board does not show the check at all, and the chat shows no result to the roller.
11. Close round 1 with the beacon untouched. **Expect:** neither player's board, chat or recap mentions scouts or the courtyard.

## D. Interruption and handover (3 min)
12. Start a combat on any scene, bind *Scouts alerted* in Pending consequences, link a Scout actor and click Apply. Then reload the GM browser (F5) immediately. **Expect:** after reload, Pending shows the delivery as applied (token found) or asks you to reconcile. Applying again creates only the missing scout, for **two scouts in total**.
13. With two GM accounts logged in, have the active GM log out mid-round. **Expect:** the other GM's boards keep working after a moment, and the run continues from its saved state.

## E. Spreadsheet (2 min)
14. Library → **Import spreadsheet** → `six-action-example.xlsx`. **Expect:** a preview showing 6 actions, then a save.
15. Change a Type cell to *Hazard* in Excel and import again. **Expect:** the import is rejected with *Actions, row N, Type*.

If any step fails, copy the console error and the step number into a GitHub issue.
