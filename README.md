# Flagstone

An open-source engine for top-down, tile-based, multiplayer RPGs that run in
the browser.

- **Self-hosted worlds** for 10-100 players: one command starts a server.
- **Grid-step movement and tick-based combat**, decided by the server.
- **Large multi-floor maps**, streamed in chunks, joined by portals.
- **Every RPG system is an optional module**: stats, inventory, combat,
  skills, NPCs, dialogue, quests, shops, trading, parties, guilds, chat, PvP.
- **Games are data files and TypeScript**, with a visual editor on top.
- **Built to be driven by an AI agent**: full command-line toolchain,
  strict validation with helpful errors, headless bot players and scenario
  tests.

## Screenshots

The starter game (`examples/starter`) with its placeholder art: the
town by day, the town at night in the rain, and the torch-lit cave.

| Town by day | Night and rain | Cave |
| --- | --- | --- |
| ![The starter town by day](docs/images/town-day.png) | ![The starter town at night in the rain, lit by lamps and a campfire](docs/images/town-night-rain.png) | ![The starter cave, lit by torches](docs/images/cave.png) |

And in play, from `flagstone capture`: the player and a bot kill a rat,
and the player picks up its loot. The run is a script
(`examples/starter/captures/rat-fight.ts`), not a recording of a person.

![The player and a bot fight a rat in the starter town and pick up its loot](docs/images/rat-fight.gif)

`pnpm docs:screenshots` takes them again with `flagstone screenshot` and
`flagstone capture`.

## Quick start

Needs Node.js 24.11 or newer.

```sh
npx @flagstone-engine/cli new mygame
cd mygame
npm install
npx flagstone dev      # open the printed URL in two tabs
```

`mygame/AUTHORING.md` explains how to make the game; `docs/deploy.md`
takes it to a public server with Docker and TLS.

## Documentation

Read it online at <https://djcrafter999.github.io/flagstone-engine/>.

- [Deploying a game](docs/deploy.md),
  [performance and load tests](docs/performance.md),
  [security](docs/10-security.md),
  [versioning and the public API](docs/versioning.md),
  [changelog](CHANGELOG.md).
- Design documents are in `docs/`, starting with
  [docs/02-architecture.md](docs/02-architecture.md).
- `pnpm docs:site` builds all of it, with the generated reference, as a
  static site in `build/site`.

## Working on the engine

```sh
pnpm install
pnpm check          # build, type-check, lint, tests
pnpm dev            # the starter game
```

The scripts in `package.json` list the other commands.

## Trust model

Game scripts and modules are ordinary TypeScript that runs with the full
privileges of the server process. Only install modules you trust.

## License

MIT. See `LICENSE`.
