# Changelog

All engine and module packages share one version (`docs/versioning.md`).
Each entry lists user-visible changes; breaking changes and deprecations
come with upgrade notes.

## Unreleased

## 1.4.0 - 2026-12-25

- Fixed (`dialogue`): a double click on an answer, or a click that arrives
  late, no longer answers the next question too. `dialogue:open` has a
  `turn`, a number that goes up each time a node is shown, and
  `dialogue:choose` takes it: an answer to a node that is no longer shown is
  refused with `not_shown`. The dialogue window sends it. A panel of your own
  should too; without `turn` the intent works as before.
- Fixed: walkers in a crowd could wait for each other for good, without a
  `core:moveBlocked`. A walker that stepped aside now walks on after 10
  steps at most, and one that waits behind others looks for another way
  after 10 seconds, or stops with `core:moveBlocked`. Games that sent
  waiting walkers off again themselves can drop that.
- Docs: the module guide has a chapter on changing the world from a module:
  tiles, transfers, moving a module's own entities, blocking a tile, what is
  saved and when, timers over a restart, weather, private copies and
  refusing what players do. The building README says what happens to a built
  tile that the game changes.
- Added (`building`, `inventory`): containers. A buildable object with
  `container: { slots }` holds items: click it to open it beside the bag and
  drag stacks either way, several players at once. Whoever may build on its
  plot may open it, off plots only its builder; `setContainerRule` replaces
  that rule. It cannot be taken down while it holds something. Contents are
  saved in one transaction with the bags. `inventory.containers` has server
  calls to read, put, take and empty, and makes a module's own entities
  containers; the events are `inventory:itemStored` and
  `inventory:itemTaken`. An entity that a game destroys itself takes its
  items with it: call `containers.empty` first to keep them.
- Added (`building`): server calls to manage plots, for rent, eviction,
  inheritance and sale. `plot` and `plots` read claims, `freePlot` frees
  one, `givePlot` hands one to a character or guild, and `allowOnPlot`
  allows or disallows a character. They work by instance and plot ID, also
  while the players are offline. `mayBuild(entity, at)` answers who may
  build at a tile, `addRule` lets a game refuse a build, and the event
  `building:plotChanged` tells of every change.
- Added: `ctx.character(idOrName)` finds a character's ID, name and entity,
  also while it is not in the world.
- Fixed (`building`): a built tile removed just before a server crash came
  back without its record, and nobody could remove it or build there. The
  records of built tiles and plots are now written with the save that
  writes the tile and the bag. Tiles that an earlier version already left
  this way stay; an admin clears them in the live editor.
- Added: `ctx.savedStore`, a module's key-value store with writes that
  commit with the next save, in one transaction with characters and maps.
  A module that takes an item and notes it keeps both or neither after a
  crash. It has the same calls and keys as `ctx.store`, which still writes
  at once. A custom `Storage` that sets `savesStore` receives these writes
  as `store` in `SaveBatch` (a subclass of `SqliteStorage` that builds its
  own batch must pass `store` on); one that does not gets them at once.
- Changed: `saveNow` called during a module's `setup` saves at the end of
  the first tick, once the maps are tracked.
- Added: a module can refuse one intent by its data.
  `ctx.guard(PlaceIntent, (instance, entity, data) => code)` gets the
  validated, typed data of that intent just before its handler runs, for
  example to keep players from building on a road or dropping a soulbound
  item. `ctx.guard(check)` works as before and runs first. In `sim`,
  `IntentRegistry.guardIntent` does the same.
- Changed: when a game's guard throws, the engine refuses that intent with
  `guard_failed` (`invalid_data` if its data is not valid) and logs the
  error, at most once a minute per intent. `IntentRegistry.onGuardFailed`
  reports each one.
- Added (`inventory`): `slots(entity)` reads the slots of a bag in order,
  and `replace(entity, slot, item, count?)` swaps what is in a slot for
  another item that stays there, for upgrades and cleansing.
- Added: the documentation is online at
  <https://djcrafter999.github.io/flagstone-engine/>, rebuilt with every
  release.
- Added (`skills`): a skill can refuse before it costs anything. Its
  `requires` script is asked just before the cost, and again when a cast
  ends, and returns nothing or a refusal code; `refusals` holds the line
  the player sees for each code. It holds for players, NPCs and
  `skills.use` from a module. No cost is paid and no cooldown starts.
- Added (`npc`): `respawn: false` on an `npc_spawner` keeps its NPCs dead
  (until a restart or a new copy of the map), and `corpseMs` in an NPC's
  content sets how long its corpse stays.
- Added (`npc`): `spawn` takes `{ level }` as its last argument, so an NPC
  appears at that level with the health and attributes of it.
- Added (`combat`): `respawn.resources` sets what respawn does to one
  resource: a share of its own instead of `restore`, or `'keep'` to leave
  it as it is, so hunger survives a death.
- Added: a command with `role: 'player'` takes short `aliases`, so
  `aliases: ['plan']` on `loop:plan` lets players type `/plan`. `/help`
  lists them. An alias that another command already uses stops the start.
- Added (`audio`): `play` at a point takes an `instance`, which keeps the
  sound in that copy of the map. Without it the sound still reaches the
  players on the map in every copy.
- Changed: the `Dockerfile` and systemd unit that `flagstone new` writes set
  `MALLOC_MMAP_THRESHOLD_=1048576`, so the server returns password-hashing
  buffers to the system after logins: about 70 MB less memory for a new game
  with 20 players. An existing game adds the line itself
  (`docs/deploy.md`, "Memory after logins").
- The browser test for frame times at night in the rain no longer runs out
  of time on machines that draw only a few frames a second.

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
