# Performance

How fast a Flagstone server is, how that is measured, and where the
headroom is. Every number on this page comes from a run of the load tests
in this repository (`pnpm test:load`), not from an estimate. The tests
print their numbers, so you can rerun them on your own hardware and
compare.

The short version: **100 players over real WebSockets and 1,000 NPCs on a
2-core machine keep the server's 99th-percentile tick time at 26-44 ms,
under the 50 ms tick interval, and the server holds steady at about
200-280 MB of memory. Each player receives about 11.5 KB/s.**

## The setup

The main test (`tools/load/scenarios/websocket.load.ts`) runs the server
the way production does and loads it the way players would:

- **Server.** A child process running `startHost` in production mode with
  SQLite storage (in memory), 20 ticks a second (a 50 ms tick interval).
- **World.** One 160x160 map, an open field with a wall around it and a
  few wall stubs. 100 spawners of 10 rats each: 1,000 NPCs that wander,
  aggro on players within 2 tiles, fight back, die, drop loot and respawn
  after 10 seconds. Modules: `stats`, `inventory`, `combat`, `npc`, `chat`.
- **Players.** 100 bots (`@flagstone-engine/bots`) in the test process,
  each on its own WebSocket with the binary codec. Every second a quarter
  of them act: most walk to a spot up to 8 tiles away, many pick a rat to
  fight, and some chat (80% local, 20% global). The bots spread over the
  whole field, so each one sees its own crowd of rats.
- **Duration.** 5 real minutes (`LOAD_MINUTES`).
- **Accounts.** Created directly with a session token per bot, so the test
  measures ticks, not password hashing or the per-address registration
  limit.
- **Same machine.** The bots run on the same two cores as the server, so
  the server gets less than the whole machine. A real server does not
  share its CPU with its players.

What is measured, every minute, by the server itself:

- **Tick time**: the time one tick takes, from applying player input
  through the simulation step to building and sending every player's
  delta. Percentiles (p50, p95, p99) and the maximum over the minute's
  1,200 ticks. The budget is the tick interval, 50 ms; the test fails if
  any minute's p99 reaches it.
- **Longest gap between tick starts**: 50 ms when the server keeps up;
  more means a tick started late (message handling or garbage collection
  between ticks).
- **Server memory**: resident set size (RSS) of the server process.
- **Bandwidth**: bytes each bot received from the server per second,
  averaged over the run.

## Results

### GitHub Actions runner, 2 vCPUs

The `load` job in CI, on GitHub's standard Linux runner for private
repositories: **2 vCPUs, 8 GB of memory** (Azure), Ubuntu 26.04, Node.js
26.14.0. Run of 2026-12-12 on Flagstone 1.1.0.

| Minute | Tick p50 | p95 | p99 | Max | Longest gap | Server RSS |
|--------|---------:|----:|----:|----:|------------:|-----------:|
| 1 | 10.1 ms | 19.3 ms | 29.2 ms | 54.5 ms | 58 ms | 211 MB |
| 2 | 10.7 ms | 19.5 ms | 26.4 ms | 43.2 ms | 53 ms | 210 MB |
| 3 | 11.3 ms | 19.7 ms | 26.3 ms | 35.7 ms | 55 ms | 273 MB |
| 4 | 11.3 ms | 20.5 ms | 30.6 ms | 48.9 ms | 56 ms | 272 MB |
| 5 | 11.0 ms | 19.9 ms | 26.5 ms | 38.6 ms | 53 ms | 241 MB |

Bandwidth: **11.48 KB/s per player** received.

### Cloud VM, pinned to 2 cores

A shared cloud VM (Intel Xeon @ 2.30 GHz, 4 vCPUs, 15 GB of memory),
with the whole test pinned to two of its vCPUs
(`taskset -c 0,1 pnpm test:load`), Node.js 26.14.0. Run of 2026-12-14 on
Flagstone 1.1.0. This machine is slower per core than the CI runner; the
numbers show how the margin shrinks on weaker hardware.

| Minute | Tick p50 | p95 | p99 | Max | Longest gap | Server RSS |
|--------|---------:|----:|----:|----:|------------:|-----------:|
| 1 | 11.6 ms | 23.2 ms | 41.7 ms | 59.6 ms | 61 ms | 280 MB |
| 2 | 12.5 ms | 26.4 ms | 44.1 ms | 100.0 ms | 102 ms | 250 MB |
| 3 | 12.1 ms | 23.0 ms | 36.4 ms | 76.6 ms | 77 ms | 216 MB |
| 4 | 12.5 ms | 25.0 ms | 39.2 ms | 64.2 ms | 68 ms | 218 MB |
| 5 | 11.8 ms | 22.1 ms | 36.9 ms | 64.2 ms | 65 ms | 203 MB |

Bandwidth: **11.68 KB/s per player** received.

### Reading the numbers

- A typical tick takes 10-12 ms of the 50 ms interval; the server is
  mostly idle. A CPU profile of this test taken for 1.0.0
  (`LOAD_CPU_PROF`, below) showed the server idle 77% of the time, with no single hot spot: socket writes
  (one write per message per player), building deltas, garbage
  collection, the spatial index and the binary encoder each took 2-5%.
- The slowest 1% of ticks stay under the budget on both machines. Single
  ticks over 50 ms happen (a garbage collection, a burst of combat), and
  the next tick starts late by that much (the longest-gap column).
- Memory rises and falls with garbage collection; it does not climb (see
  the soak test below).
- At 11.5 KB/s, 100 players need about 1.2 MB/s (about 9 Mbit/s) of
  upload from the server. The number depends on how many entities each
  player can see; this scene is busy (every player stands among rats).

## Simulation alone

`tools/load/scenarios/bots-and-npcs.load.ts` runs the same scene with the
bots in the server's process and on simulated time: no sockets, no JSON
or binary encoding, as fast as the machine goes. It isolates the
simulation (movement, NPC behaviour, combat, loot, chat) from the network.
Range of the per-minute tick times over 5 simulated minutes:

| Machine | p50 | p95 | p99 | Max |
|---------|----:|----:|----:|----:|
| GitHub runner, 2 vCPUs (2026-12-12) | 6.0-6.8 ms | 9.3-13.1 ms | 22.4-27.8 ms | 35.6-51.6 ms |
| Cloud VM, 2 pinned cores (2026-12-14) | 8.8-9.7 ms | 16.5-17.4 ms | 32.4-40.4 ms | 53.0-73.6 ms |

## Soak test

`tools/load/scenarios/soak.load.ts` looks for memory leaks:

- **One simulated hour** of 30 players from a pool of 60 in a town with
  NPCs. Each minute five players leave and others come back (new
  connections, saved characters); they walk, fight, chat and take a portal
  into a per-player dungeon instance, which is released 20 seconds after
  it empties. The heap is sampled each minute after two forced garbage
  collections. The test fails if the mean of the last five minutes is
  8 MB or more above that of minutes 10-14.
  - GitHub runner: 28.9 MB after warm-up, 29.0 MB at the end.
  - Cloud VM: 28.9 MB after warm-up, 28.9 MB at the end.
- **1,000 WebSocket connections that come and go** (half binary, half
  JSON; every tenth plays a character). Afterwards `/health` must report
  0 connections and 0 players, and the heap must grow by less than 10 MB.
  - Both machines: 1.6 MB of growth over 900 connections after warm-up.

## Client frame time

The browser test in `e2e/tests/smoke.spec.ts` runs the starter game's
town at night in the rain, by a campfire, with all four effect modules
(`lighting`, `particles`, `weather`, `audio`), and checks that the 95th
percentile of the client's frame time over 100 frames is under 16 ms (60
frames a second). Frame time is the main thread's CPU time per frame
(`?stats` in the page URL shows it); GPU time is not included.

Measured in headless Chromium with software WebGL (SwiftShader), both
pinned to the same 2 cores of the cloud VM above, on 2026-12-14:
**p95 3 ms**. The same test passes in CI for every release.

## Saves

`tools/load/scenarios/saves.load.ts` measures `server.save()`, which runs
inside a tick, on maps of 200x200 tiles that already hold changed tiles and
saved entities. SQLite file, Node.js 24.24, 4-vCPU cloud VM, 2026-12-24,
median of 7:

| Already saved | Changed since the last save | 1.2.2 | 1.3.0 |
|---|---|---:|---:|
| 1,000 tiles | 1 tile | 2.2 ms | under 0.1 ms |
| 10,000 tiles | 1 tile | 23.6 ms | under 0.1 ms |
| 30,000 tiles | 1 tile | 76.5 ms | under 0.1 ms |
| 5,000 entities | 1 entity | 15.7 ms | under 0.1 ms |
| 10,000 tiles and 5,000 entities | 1 tile | 38.3 ms | under 0.1 ms |
| 20 maps with 10,000 tiles each | 1 tile on every map | 521 ms | 0.2 ms |
| nothing | 1,000 tiles | 1.5 ms | 1.3 ms |
| nothing | 10,000 tiles | 16.6 ms | 14.5 ms |

What counts is how much changes within one save interval (10 seconds by
default), over all maps together: about 1.5 ms per 1,000 tiles.

## Parties in private copies

`tools/load/scenarios/parties.load.ts` puts 15 parties of 4 in private
copies of a dungeon with 20 NPCs each, with 13 more copies left open and
empty, for one simulated minute. In-process, as in "Simulation alone".
Node.js 22.24, 4-vCPU cloud VM, 2026-12-27:

| | p50 | p95 | p99 | Max |
|---|----:|----:|----:|----:|
| Before the look-up kept an index | 2.6 ms | 11.0 ms | 13.0 ms | 14.3 ms |
| After | 1.7 ms | 2.8 ms | 3.7 ms | 7.1 ms |

## Run it yourself

From a checkout of the repository:

```sh
pnpm install
pnpm build
pnpm test:load                         # all load tests, about 8 minutes
taskset -c 0,1 pnpm test:load          # Linux: pinned to two cores
LOAD_MINUTES=1 pnpm test:load          # a shorter WebSocket run
LOAD_BOTS=200 pnpm test:load           # more players
LOAD_CPU_PROF=prof pnpm test:load      # also write a CPU profile of the server to prof/
SOAK_MINUTES=10 pnpm test:load         # a shorter soak
```

The WebSocket test prints one line per minute from the server
(`server minute 1: {"p50": ..., "p99": ..., "worstGapMs": ..., "rssMb": ...}`)
and a summary with the bandwidth per player. On a running game,
`flagstone inspect ticks` reports the same tick percentiles for the last
minute.

For sizing a real server, see [Deploying a Flagstone game](deploy.md):
one or two cores and 1 GB of memory serve about 100 players.

## Known headroom

Nothing has been tuned for speed yet, because nothing dominated the
profile. Two changes are planned for when a game needs more:

- **Batched socket writes and per-field deltas.** Socket writes are the
  largest single cost at 100 players: today the server makes one write
  per message per player. Writing each player's messages for a tick in
  one write, and sending only the fields of an entity that changed, are
  the next savings for more players.
- **An NPC think budget.** NPC decision costs grow with the NPC count and
  their aggro radius. A per-instance budget, or letting NPCs far from any
  player sleep, would let bigger worlds hold more NPCs.
