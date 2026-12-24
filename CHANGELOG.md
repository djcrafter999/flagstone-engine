# Changelog

All engine and module packages share one version (`docs/versioning.md`).
Each entry lists user-visible changes; breaking changes and deprecations
come with upgrade notes.

## Unreleased

## 1.3.0 - 2026-12-24

- Fixed: a long walk around walls or over uneven ground stopped for good
  (`core:moveBlocked`) at the first entity standing in its way, even with
  free tiles beside it. 1.2.2 brought this in when it bounded the re-plan's
  search. A walker that finds no new way to its goal within that bound now
  looks for the nearest way back onto its own path, and walks on from there.
- Fixed (`bots`): `moveTo` answered `stopped` while the bot's walk was only
  waiting for a slower walker in front of it (since 1.2.2). Scenario tests
  could fail on it.
- Changed: a save writes only the tiles and entities that changed since the
  last one, not everything the map has saved. One changed tile on a map
  with 10,000 of them took 24 ms of a 50 ms tick and now takes under
  0.1 ms. Saved worlds load as before, in both directions: nothing about
  the database format changed.
- Added: `MapInstance.watchTiles` and `EntityStore.watchChanges` report
  every change to an instance's tile overrides and components. A custom
  `Storage` that sets `savesChanges` receives `tileChanges` and
  `entityChanges` in `InstanceSave`; one that does not gets whole states,
  as before.
- Fixed: a private instance that was entered again before its last save was
  written lost the changes of that save.
- Fixed: saved entities on a map lost the data of a module that was turned
  off. It is kept, as it is for characters.
- Changed: the `CLAUDE.md` that `flagstone new` writes says to search the
  open and closed engine issues before reporting one, not only the open
  ones.
- Changed: the sample project instructions in "Start a game with Claude
  Code" have Claude merge its own pull requests once their checks pass,
  instead of leaving the merge to you.

## 1.2.2 - 2026-12-21

- Fixed: a walker whose next tile was taken re-planned with a search over
  the whole map (10,000 tiles). With the only way on taken, such as a
  walker standing in a one-tile door, every attempt cost that much and
  ticks slowed badly. The re-plan now searches for a detour near the
  walk only.
- Fixed: two walkers meeting head-on in a one-tile door stopped for good.
  Now one steps aside (the one with room beside it), lets the other pass
  and walks on. A walker whose next tile is being left by another walker
  waits for it instead of stopping, so walkers follow each other through
  corridors.
- Fixed: a player sent to a taken tile (a transfer, a teleport, stairs)
  could be put on a portal or trigger beside it, without it firing. The
  nearest tile without a portal or trigger is used now, unless there is
  no other free tile.
- Fixed (`npc`): an `onSpawn` script that used another module's API
  (`ctx.use('npc')`) stopped the server starting when a spawner placed
  its NPC at boot. Scripts that modules run during start-up now run once
  every module is set up.
- Fixed (`audio`): `play` at a point without `to` reached nobody on a
  map with an instance policy (such as `perParty`), because it looked only
  in the map's shared copy. It reaches the players on that map, in every
  copy.
- Fixed (`quests`): a `reach` objective refused a `floor` below 0.
- Fixed (`trade`): after accepting a trade by asking back with T, the
  Trade requests panel kept the other player's request.
- Fixed (`stats`): the client's `own()` and the character frame showed a
  private resource's maximum as its current value.
- Fixed (`client`): a window in the centre was drawn under corner panels
  created after it.

## 1.2.1 - 2026-12-18

- Fixed: an NPC that re-planned around another walker could still walk
  through a portal and leave its map (the 1.1.3 fix covered only the
  NPC's own walks). When the next tile of a path is taken, the re-plan
  now enters no portal that the path did not already enter, so a player
  walking to a portal still reaches it.
- Fixed (`npc`): `spawn` (and spawners) could place an NPC on a portal
  tile when the tiles around the spawn point were taken. Spawns, and flee
  and chase targets, now skip portal tiles.

## 1.2.0 - 2026-12-16

- Added: `flagstone capture <script> [dir]` plays a game from a script
  and records it. The script drives one player in the real browser
  client (mouse and keys) and bots as other players, runs admin
  commands, and saves PNG stills and animated GIFs (`--webm` also saves
  a video). A failed check exits 1, so a capture doubles as a test of
  real play. Scripts export `const name = capture(async (c) => ...)`, with
  `capture` from `@flagstone-engine/cli`. The README shows a clip of the starter made
  this way.
- Added (`building`, `guilds`): guild-owned building plots. A member
  whose rank has the new `plots` permission claims a plot for the guild
  (`building:claim {for: 'guild'}`, or "Claim for guild" in the build
  window). Every current member builds there, membership counts at
  once, and the guild's plots are free again when it ends. New config
  `maxGuildPlots` (default 1); `BuildingApi` gains `claim` and
  `abandon`, and `plotOwner` returns `guild:<id>` for a guild plot. The
  default leader and officer ranks get `plots`; games with their own
  `ranks` add it where they want it.

## 1.1.3 - 2026-12-16

- Fixed (`npc`): an NPC's `onThink` script did not run while the NPC was
  chasing, returning home or fleeing, so it could not act in a fight. It
  now runs after every think, with the state the NPC chose.
- Fixed (`npc`): a wandering, chasing or fleeing NPC could walk onto a
  portal and leave its map. NPCs now never step on a portal tile and walk
  around them.
- Fixed: `flagstone map render --effects` failed with TWC041 when the
  game's content named a script (such as an NPC's `onThink`), or when a
  chat line reached the player during the render. It now runs the game
  with its scripts, and the chat client makes its window's elements only
  once the window is shown.
- Fixed (`combat`): with a target selected, the browser client walked the
  player back to it every 400 ms, so walking away only worked after
  Escape. A ground click or a movement key now stops following the
  target; the target stays selected.

## 1.1.2 - 2026-12-16

- Fixed: `flagstone build` (and, more rarely, other commands) could
  finish its work and then never exit on Node 24, a bug in Node's exit
  (nodejs/node#64274). The CLI now turns off the V8 compilers whose
  background jobs cause it (decision 0069).
- The browser tests wait for the game instead of fixed times, and on CI
  retry a failed test once and report it as flaky (decision 0070).

## 1.1.1 - 2026-12-15

- Flagstone now runs on Node.js 24.11 or newer (was 26.14). The
  browser-only packages (`client`, `renderer-pixi`, `ui`, `editor`) no
  longer declare a Node version. New games keep Node 26 in `.nvmrc` and
  their `Dockerfile`.
- The README shows three screenshots of the starter game, also on the
  docs site and the CLI's npm page; `pnpm docs:screenshots` takes them
  again.
- A performance page (`docs/performance.md`, also on the docs site): how
  the load and soak tests work, measured tick times, memory and bandwidth
  for 100 players and 1,000 NPCs on two cores, the client frame time, and
  how to rerun them.
- Fixed: a server crash could duplicate or lose an item that had moved
  between a player and the ground since the last save, when a trade or a
  logout was saved in between. Every save now writes all unsaved changes
  together. `docs/deploy.md` says what a crash loses (at most one save
  interval, never half of a trade); a new crash test checks it.

## 1.1.0 - 2026-12-12

- A contributing guide (`CONTRIBUTING.md`), also on the docs site.
- `flagstone new` sets the game up as its own repository and Claude Code
  project: a CI workflow (`.github/workflows/ci.yml`), `.nvmrc`,
  `.claude/settings.json` (installs packages when a session starts
  without them), `docs/design.md`, `CREDITS.md`, and `art-source/` for art
  packs, which the new `.gitignore` leaves out. The game's `CLAUDE.md`
  says how to report engine issues and upgrade the engine.
- A guide, "Start a game with Claude Code" (`docs/game-projects.md`), also
  on the docs site.

## 1.0.1 - 2026-12-11

No changes to the engine or modules.

- Packages are now released through npm trusted publishing and carry
  provenance statements.
- Clearer description for `@flagstone-engine/editor`.

## 1.0.0 - 2026-12-11

The first public release. Flagstone is an open-source TypeScript engine
for top-down, tile-based, multiplayer browser RPGs: an authoritative Node
server, a PixiJS browser client, SQLite storage and optional RPG modules,
made to be driven by an AI agent from the command line.

### Engine

- Deterministic simulation (`@flagstone-engine/sim`): entities and components,
  grid movement with move costs, pathfinding, line of sight, floors,
  map instances and transfers, scripts, a seeded RNG.
- Authoritative server (`@flagstone-engine/server`): accounts with scrypt
  passwords, sessions, characters, interest management by chunks,
  persistence of characters and opt-in world state, admin commands and an
  audit log, reconnect with linger.
- Browser client (`@flagstone-engine/client`, `@flagstone-engine/renderer-pixi`,
  `@flagstone-engine/ui`): interpolation, optimistic movement for the local
  player, roofs and floors, HTML panels, a client-module API with effect
  layers.
- Network protocol 4 with a compact binary codec (JSON for debugging),
  rate limits for intents and for every message, per-IP connection
  limits.

### Authoring

- Game project format: `flagstone.config.ts`, content JSON, maps in
  chunks, ASCII maps, Tiled import, map scripts; JSON Schemas for all of
  them.
- The `flagstone` CLI: `new`, `dev` (hot reload, live editor), `validate`
  with coded problems and fixes, `map` tools, `content`, `art`, `docs`,
  `schema`, `screenshot`, `test` (scenario tests with bots on simulated
  time), `inspect`, `admin`, `db`, and `build` / `start` for production.
  Every command takes `--json`.
- The editor: offline map and content editing, then live editing of the
  running world with presence, and an admin panel.

### Modules

stats, flags, inventory, combat, npc, chat, quests, shops, dialogue,
skills, trade, parties, guilds, pvp, instances, building, lighting,
particles, weather and audio, plus `kit-rpg` to enable the RPG set at
once. Each works alone or with the others.

### Operations

- `flagstone build` and `flagstone start`: a production server without
  file watching, with JSON logs and a clean save on SIGTERM.
- New games include a `Dockerfile` and `deploy/` files for Docker Compose
  with Caddy (automatic TLS) or systemd, with daily backups
  (`docs/deploy.md`).
- Security review (`docs/10-security.md`), fuzzing of the decoders and the
  live server, load and soak tests: 100 players and 1,000 NPCs keep the
  tick p99 near half the 50 ms budget on two cores.
