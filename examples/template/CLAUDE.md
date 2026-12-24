# My Game

A Flagstone game (top-down, tile-based, multiplayer, in the browser).

## Read first

1. `docs/design.md`: what the game is. Keep it current.
2. `AUTHORING.md`: the folder, the content formats, scripts and tests.
   `npx flagstone docs` has the full reference.
3. The open issues of this repository that the task touches: they are
   the backlog.

## How to work

- Change the game in small steps. After each: `npx flagstone validate`,
  then `npx flagstone test`. Both must pass before you move on.
- Look at your maps (`npx flagstone map ascii <map>`) and, for art and UI,
  take a screenshot (`npx flagstone screenshot --out shot.png`) and look at it.
- Start new content from existing objects (`npx flagstone content new
  <type> <name> --from <id>`); add art with `npx flagstone art`.
- Write a scenario test in `tests/` for every rule a script implements.
- Use `--json` when you parse a command's output.
- When a rule, map or system changes, update `docs/design.md` in the same
  commit. Ideas and bugs for later become issues, not notes.
- Commits are small, one change each, with an imperative subject
  (`maps: add the mill`). Work on a branch and open a pull request;
  CI (`.github/workflows/ci.yml`) runs validate, test and build.
- Commit `package-lock.json`: CI installs from it with `npm ci`.

## Rules

- Content is JSON in `content/`; logic is TypeScript in `scripts/`.
- Scripts are deterministic: use `ctx.rng` and ticks, never `Math.random`
  or `Date`.
- IDs are `mygame:<name>`.
- `data/` holds the database and generated files: never commit it.
- Art packs as bought go in `art-source/`, which git ignores. Only what
  `npx flagstone art` imports into `content/` is committed. List every
  art, sound and music source with its license in `CREDITS.md`. A
  repository holding paid art stays private.

## The engine

- Do not edit `node_modules/` or the engine, and do not work around an
  engine bug in the game. Stop and report it instead.
- Report engine problems as an issue on
  [djcrafter999/flagstone-engine](https://github.com/djcrafter999/flagstone-engine/issues).
  Search the open and closed issues first: a closed one may name the
  release that fixes it. Include the engine version (from
  `package-lock.json`), the command and its full output with the problem
  code, and a failing scenario test that shows the problem as the
  smallest repro. Never push to that repository.
- A module only this game needs lives here (`npx flagstone module new
  <id>`). One that any game could use is proposed as an engine issue.
- To upgrade the engine: read the
  [CHANGELOG](https://github.com/djcrafter999/flagstone-engine/blob/main/CHANGELOG.md),
  run `npm install @flagstone-engine/cli@latest` and the same for each
  `@flagstone-engine/*` package in `package.json` (all at one version),
  then validate and test.
