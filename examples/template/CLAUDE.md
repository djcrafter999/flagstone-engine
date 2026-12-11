# My Game

A Flagstone game (top-down, tile-based, multiplayer, in the browser).
Read `AUTHORING.md` first: it explains the folder, the content formats,
scripts and tests. `npx flagstone docs` has the full reference.

## How to work

- Change the game in small steps. After each: `npx flagstone validate`,
  then `npx flagstone test`. Both must pass before you move on.
- Look at your maps (`npx flagstone map ascii <map>`) and, for art and UI,
  take a screenshot (`npx flagstone screenshot --out shot.png`) and look at it.
- Start new content from existing objects (`npx flagstone content new
  <type> <name> --from <id>`); add art with `npx flagstone art`.
- Write a scenario test in `tests/` for every rule a script implements.
- Use `--json` when you parse a command's output.

## Rules

- Content is JSON in `content/`; logic is TypeScript in `scripts/`.
- Scripts are deterministic: use `ctx.rng` and ticks, never `Math.random`
  or `Date`.
- IDs are `mygame:<name>`.
- Do not edit `node_modules/` or the engine. If the engine seems to lack
  something, say so instead of working around it.
- `data/` holds the database and generated files: never commit it.
