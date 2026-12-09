# Changelog

## 1.0.2
- Removed the "maximum" compatibility caps (core "14" and dnd5e "6"). Foundry compares versions part by part, so 14.369 could read as newer than "14" and 6.0.6 as newer than "6", marking the module unavailable and switching it off.

## 1.0.1
- Declares Foundry 14.369 as the verified build (minimum stays 14.367, the dnd5e 6.0.6 minimum). The 14.369 release notes list no breaking changes and none of its fixes touch APIs this module uses. Still not run in a live world; see VERIFY.md.

## 1.0.0
- First release: rules engine, GM and player boards, editor, spreadsheet and JSON import/export, pending consequences, encrypted GM data, The Flooded Watchtower demo, four starter structures, Pursuit and Infiltration examples.
- Targeted at Foundry v14 (14.367+) and dnd5e 6.0.6. Automated tests only; not yet verified in a live world (see VERIFY.md).
