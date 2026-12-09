# Skill Challenges — repository

The installable module is in [`skill-challenges/`](skill-challenges/README.md). It contains the full README, `GUIDE.md` (GM walkthrough) and `VERIFY.md` (in-world checks).

- `tests/`: Node test suite (`npm test`), including the deterministic Flooded Watchtower acceptance script and edge cases.
- `tools/`: builds the spreadsheets (`build-workbooks.mjs`) and example JSON (`build-examples.mjs`).
- `.github/workflows/release.yml`: publishing a GitHub release named `v1.0.0` runs the tests, then attaches `module.json` and `skill-challenges.zip`, so the manifest URL `https://github.com/Zeph10/SkillChallenges/releases/latest/download/module.json` works.
