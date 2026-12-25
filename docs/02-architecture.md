# 02 - Architecture

## Overview

```
                 game project (data + scripts + art)
                              |
        +---------------------+----------------------+
        |                     |                      |
   flagstone CLI          server                 editor
   (validate, test,     (Node process)          (browser)
    render, bots)            |
                        WebSocket + HTTP
                             |
                    client (browser) ---- bots (headless clients)
```

One server process hosts one world. It loads a game project, runs the
simulation on a fixed tick, persists to SQLite and serves the browser client.

## Repository layout

A pnpm workspace monorepo.

```
packages/
  schema/          content + map schemas (zod), IDs, validation, JSON Schema export
  protocol/        network message types, binary and JSON codecs
  sim/             the simulation core. Pure logic, no I/O
  server/          Node host: sockets, sessions, accounts, storage, interest, admin
  client/          browser runtime: connection, state mirror, input, camera, UI host
  renderer-pixi/   PixiJS implementation of the Renderer interface
  ui/              default HTML UI kit (login, character select, chat, panel frame)
  bots/            headless client that speaks the real protocol
  testkit/         scenario test harness: in-process server + bots, simulated time
  cli/             the `flagstone` command; `web/` is the browser app entry (decision 0012)
  tiled-import/    Tiled -> Flagstone converter
  editor/          browser editor (M7+)
modules/
  stats/ inventory/ combat/ npc/ chat/ ...   one package per optional module
  kit-rpg/         preset that enables the standard set
examples/
  starter/         the reference game used by acceptance tests
  template/        the game `flagstone new` copies (with Docker and deploy files)
tools/
  placeholder-art/ script that generates the shipped placeholder tiles/sprites
  boundaries/      the dependency-rule checker run by `pnpm lint`
  load/            load and soak tests (`pnpm test:load`)
  fuzz/            fuzz tests (`pnpm test:fuzz`)
  release/         packing, the install test, API reports, publishing
  docs-site/       the static documentation site (`pnpm docs:site`)
e2e/               Playwright browser tests
docs/
```

## Dependency rules (enforced by lint)

Each package may import only the engine packages listed for it. The same
table is the data in `tools/boundaries/src/policy.ts`, which `pnpm lint`
checks (decision 0003); changing it needs a decision record.

| Package | Runs in | May import |
|---------|---------|------------|
| schema | Node + browser | (none) |
| protocol | Node + browser | schema |
| sim | Node + browser | schema, protocol |
| server | Node | schema, protocol, sim |
| client | browser | schema, protocol, sim |
| renderer-pixi | browser | schema, protocol, sim, client |
| ui | browser | schema, protocol, sim, client |
| bots | Node | schema, protocol, sim |
| testkit | Node | schema, protocol, sim, server, bots |
| tiled-import | Node | schema |
| editor | browser | schema, protocol, sim, client, renderer-pixi, ui |
| cli | Node | every engine package |
| modules/* | per part | schema, protocol, sim, server (server part), client (client part), other modules |

- Tests may use any package as a dev dependency (for example `testkit`).
- `cli` never imports a module statically; it loads the modules a game's
  config names at run time.
- `schema`, `protocol`, `sim` must run unchanged in Node and the browser. No
  `node:*` imports, no DOM.
- `sim` must not import `server` or `client`.
- Only `renderer-pixi` imports `pixi.js`.
- Only `server` (and `cli`) import the SQLite driver.
- No engine package imports a module. The core has zero RPG knowledge.

## The simulation core (`sim`)

### Determinism

The sim is deterministic given its inputs. Rules:

- Time is the tick counter. Never read the wall clock inside `sim` or module
  simulation code.
- Randomness comes from the world's seeded RNG (`world.rng`). Never
  `Math.random()`.
- Iterate entities and maps in a stable order (ascending ID).

This makes scenario tests exact and allows record/replay debugging.

### Tick

Default 20 ticks per second (`tickRate` in project config). Durations in
content are written in milliseconds and converted to ticks at load, rounding
up, so content does not depend on tick rate.

Each tick, per map instance:

1. Drain queued intents (from clients, bots, scripts).
2. Run systems in their declared order.
3. Run due scheduled tasks.
4. Flush events.
5. Collect state changes for replication and persistence (dirty tracking).

### Entities and components

A light entity-component model.

- An **entity** is a numeric ID inside one map instance.
- A **component** is a plain serializable object registered with:
  `id`, zod `schema`, `version` + `migrate`, `persist: boolean`, and
  `sync: 'none' | 'owner' | 'observers'` (who it replicates to).
- A **system** is a function run every tick (or every N ticks) with a declared
  order relative to other systems (`before` / `after`).
- **Intents** are typed, schema-validated requests ("move north", "attack 42").
  Each has one handler. Handlers reject with a reason code.
- **Events** are typed facts ("entity died") on a synchronous bus within the
  tick. Events may be marked `broadcast` to send to observing clients.

Core components: `Position {x, y, floor, facing}`, `Movement {speedMs, path,
progress}`, `Sprite {spriteId, animation}`, `Blocker {movement, sight}`,
`Name`, `PlayerControlled {characterId}`, `Portal`, `Trigger`.

### Core services available to modules

- Map queries: tile flags, occupancy, entities at/near, range.
- Pathfinding: A* on the walkable grid of one floor, with stair/ramp links
  between floors; bounded search budget per call.
- Line of sight: Bresenham over `blocksSight` flags and blocking entities.
- Scheduler: run a callback after N ms (converted to ticks) or every N ms.
- Transient entities: entities with a lifetime, used for projectiles/effects.
- Seeded RNG, content registry lookup, per-module key-value store,
  written at once or with the next save (decision 0081).

### Maps, floors, chunks, instances

- A **map template** is authored content: size, floors, tile layers, placed
  entities, properties. See `03-content-and-maps.md`.
- A **map instance** is a running copy: `(templateId, instanceKey)`. It holds
  live entities and a sparse **tile override** layer on top of the template.
- Instance policies (on the template): `shared` (one instance, created at
  boot, the default). Other policies (`perParty`, `perPlayer`) are added by
  the instances module later; the core `InstanceManager` already supports
  create/destroy/lookup by key.
- Storage and replication work in **chunks** of 32x32 tiles per floor.
- **Portals** move an entity to `(template, instancePolicy, x, y, floor)`.
  **Stairs** change floor within a map. Both are core.

### Movement (grid-step)

- An entity occupies one tile. Moving takes `speedMs` (per tile, modified by
  tile cost) during which the destination tile is reserved.
- Intents: `step(direction)` and `moveTo(x, y, floor)` (server pathfinds and
  walks the path; a new intent replaces the old path).
- Every intent carries a client sequence number and gets an ack or reject.
  The browser client predicts the local player's steps (decision 0049): a
  key or a click starts the step on screen at once; the server's step with
  the same tiles is drawn from the predicted start, and anything else the
  server says (another step, a reject, no answer) wins.
- Diagonal movement is a project setting (default off).

## Server

- **HTTP**: static client files, `POST /auth/register`, `POST /auth/login`,
  `POST /auth/logout`, health check, the loopback-only admin endpoint for
  the CLI (decision 0025), and (dev only) content hot-reload
  notifications.
- **WebSocket**: one connection per player session. See `04-protocol.md`.
- **Sessions/accounts**: auth provider interface; default provider stores
  salted `scrypt` hashes (Node `crypto`, no native dependency). Login is
  rate-limited per IP and per account (decision 0021). A dropped player's
  character lingers for `server.lingerMs` and is resumed by the next login
  (decision 0024).
- **Interest management**: each player subscribes to chunks within
  `viewRadius` tiles on relevant floors. The server sends entity
  enter/update/leave only for subscribed chunks, and chunk tile data once
  (client caches by content hash).
- **Persistence**: `Storage` interface, SQLite implementation in WAL mode.
  Dirty characters and instances are flushed every `saveIntervalMs`
  (default 10 s), on logout, after a trade and on shutdown. All writes for
  one flush happen in one transaction, and every flush writes all dirty
  records, so a crash loses at most one interval and never half of an item
  move (decision 0066, `docs/deploy.md`). Persisted components carry their version and migrate
  on load (decision 0022).
- **Admin**: roles, command registry (modules add commands), audit log
  table, server console (decision 0023).
- **Module host**: loads modules in dependency order, wires registrations.
- **Graceful shutdown**: stop accepting, flush, close.
- **Budget**: a tick must finish inside its interval with 100 players and
  1,000 NPCs on a mid-range machine. The server logs tick time percentiles.

### Storage tables (initial)

`accounts`, `sessions`, `characters` (core columns + JSON of persisted
components), `instances`, `instance_entities`, `instance_tile_overrides`,
`module_kv`, `audit_log`, `schema_migrations`. Each persisted component
carries its schema version; migrations run on load. A save writes the
characters, tiles and entities that changed since the last one, in one
transaction (decisions 0066 and 0076).

## Client

- **Connection**: handshake, reconnect with backoff, time sync.
- **State mirror**: local copy of replicated entities and loaded chunks.
- **Presentation**: interpolates sprites between tiles over the move
  duration; plays animations; integer zoom with nearest-neighbour scaling.
- **Input**: click-to-move, click-to-target, WASD/arrow stepping, key
  bindings registry (modules add bindings).
- **Renderer interface**: tile layers per floor, sprites with anchor and
  draw-order sort key, world-attached labels/bars/floating text, effect-layer
  hook for optional modules, camera. `renderer-pixi` implements it.
- **Effect layers** (decision 0047): client modules add layers with
  `ctx.effect({id, slot, draw})`; `draw(frame)` returns renderer-neutral
  draw lists (rects, circles, lines, sprite frames) for the `world` slot
  (tiles, per floor, above overhead layers), the `screen` slot (CSS
  pixels) or the `light` slot (ambient colour and lights, multiplied over
  the world). `rasterizeEffects` draws the same lists without a DOM for
  golden images and `map render --effects`; `headlessClient` runs client
  modules in Node. Effects that must look the same everywhere are pure
  functions of `ctx.clock()` (server time) and a seed.
- **Draw order**: floors bottom to top; within a floor, ground layers, then
  a y-sorted pass containing entities and "tall" object tiles, then overhead
  layers. Floors above the player are hidden when the player is under a roof
  (project-configurable rule).
- **UI host**: an HTML layer over the canvas with a panel registry. The UI
  kit uses Preact with signals. Modules register panels and HUD widgets.
  Games theme it with CSS variables.

## Modules

See `05-modules.md`. A module has three entry points (`shared`, `server`,
`client`, plus optional `editor`) so server code never ships to browsers.

## Tooling and stack

- Node current LTS, pnpm workspaces, TypeScript strict, ES modules.
- Vite for client/editor bundles; `tsx` or equivalent for running TS scripts.
- Vitest for unit and scenario tests; Playwright for browser smoke tests and
  screenshots.
- Biome for lint and format.
- zod for schemas (and JSON Schema generation).
- `ws` for WebSockets, Node's built-in `node:sqlite` for SQLite (decided in
  M3, decision 0020).
- `preact` and `@preact/signals` for the UI kit (decision 0026).
- Use the latest stable version of each at install time; record exact
  versions in the lockfile. Any dependency not listed here needs a short
  decision record before it is added.

## Security posture (v1)

- The server never trusts the client: every intent is schema-validated,
  rate-limited and checked against game rules (range, cooldown, ownership).
- The client only receives what its player may know (interest management;
  `sync: 'owner'` components go only to the owner).
- TLS is provided by a reverse proxy; document this in the deployment guide.
- Modules and scripts are trusted code. State this clearly in the README.
