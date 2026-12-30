# 07 - AI authoring toolchain

Flagstone's first user is an AI agent working in a terminal. This document
defines what that requires. These are product features, not developer
conveniences.

## Principles

1. **Everything is reachable from the CLI.** Any action available in the
   editor is also a command or a file edit.
2. **Every command has `--json` output** with a stable shape, and a non-zero
   exit code on failure.
3. **Errors teach.** Each error has a stable code, the exact location, what
   was expected, and a suggested fix. Unknown IDs suggest the nearest match.
4. **The agent can see.** Maps and the running game can be rendered to PNG
   so the agent can inspect them.
5. **The agent can play.** Scripted bots drive real client sessions; whole
   gameplay scenarios run headless in seconds.
6. **Fast feedback.** `validate` on the starter game under 2 s; the scenario
   suite under 60 s. Time in tests is simulated, never slept.
7. **Docs ship with the tool.** A new game project contains an authoring
   guide written for an AI reader.

## CLI

```
flagstone new <name>                scaffold a game project
flagstone dev                       server + client + editor (/editor/), hot reload
flagstone build [--out dir]         build the game's browser client for start
flagstone start [--port --host --db --trust-proxy]
                                     production server
flagstone validate [--json]         check the whole project
flagstone test [pattern]            run scenario tests headless
flagstone schema [name] [--out dir] list, print or write JSON Schemas for all
                                     content types and module configs
flagstone docs [topic]              print reference for config, content types,
                                     entities, modules (config, intents, events,
                                     components, README), CLI, error codes
flagstone map <subcommand>          new, fill, rect, line, stamp, place,
                                     remove, script, ascii, render, check, info
flagstone import-tiled <file>       convert a Tiled map
flagstone content list|show|new     browse and scaffold content objects
flagstone module new <id>           scaffold a game-local module
flagstone art inspect <png>         report size, grid guess, palette; write
                                     a contact sheet with tile indices overlaid
flagstone art tileset|sprite ...    create definitions from an image
flagstone capture <script> [dir]    play a script (browser player + bots) and
                                     save PNG stills and GIFs
flagstone screenshot [--as user]    capture the browser client view to PNG
flagstone inspect <query>           query a running dev server (players,
                                     instances, at x y, entity <id>)
flagstone admin <command>           run an admin command on a running server
                                     (`instance reset <map> [instance]`,
                                     `instances:list`, `building:plots`, ...)
flagstone db backup|migrate         database maintenance
```

`flagstone docs` is generated from the same schemas and module definitions
the engine runs on, so it cannot go stale. `docs module
<id>` also prints the module's server API interface from its type
declarations. Every problem code is in one catalogue (`docs errors`).

`flagstone art inspect` matters because art packs arrive as PNG
sheets with no metadata: the contact sheet with numbered cells lets the
agent look at the image and write correct tileset and sprite definitions.

## Bots

`packages/bots` provides a headless client that speaks the real protocol.

```ts
const alice = await connectBot(server, { name: 'alice' });
await alice.moveTo(12, 8);
await alice.intent('combat:setTarget', { entityId: rat.id });
await alice.waitFor(() => alice.see(rat.id) === undefined);
```

- Works against a remote server (real time) or, through `packages/testkit`,
  an in-process server (simulated time). `bots` itself never imports
  `server`.
- Helpers: `moveTo`, `step`, `intent`, `waitFor(predicate, {timeoutTicks})`,
  `see`, `find(name)`, `entities`, `self`, `events`, `command`, and with
  the chat module `say(text, channel?, to?)` and `heard()`. Intent helpers
  return `{ok: true}` or `{ok: false, code}`.
- Network delay: `world.bot('alice', { delayTicks: 2 })` in a scenario test
  and `connectBot(server, { name: 'alice', delayMs: 100 })` in real time hold
  everything the bot sends and gets for that long, each way. A test stays
  deterministic, so it can check a parry window or who hits first when one
  player is far away. `flagstone dev --lag-ms` counts the round trip instead:
  `delayMs: 75` is like `--lag-ms 150`.

## Scenario tests

```ts
scenario('two players kill a rat and loot it', async (t) => {
  const world = await t.startGame('examples/starter');
  const [a, b] = await t.bots('alice', 'bob');
  ...
  await world.advance({ seconds: 30 });
  expect(a.inventory()).toContainItem('starter:rat_tail');
  await world.restart();           // flush, stop, boot from the same DB
  expect((await t.bot('alice')).inventory()).toContainItem('starter:rat_tail');
});
```

- The harness (`packages/testkit`) boots a server in-process with an in-memory or temp-file
  SQLite database and a fixed RNG seed.
- `world.advance` runs ticks as fast as possible.
- `world.restart` proves persistence.
- `world.command(line)` runs an admin command, `world.instance(map)`
  gives a running instance, `world.ascii(floor, map)` draws any map.
- `world.editor(name, {role?, tab?})` joins as a live editor: an
  `EditorBot` with `edit(ops, {label, target})`, `undo`, `redo`,
  `cursor(...)`, `others()` (presence), `edits()` (what other editors did)
  and `query(what)` (the admin panel's data). It is how a test (or an agent
  driving a running server) proves that live edits reach players:

```ts
const ed = await world.editor('ann');
const r = await ed.edit([{ op: 'setTiles', mapId: 'starter:town', floor: 0, layer: 'ground', cells: [{ x: 5, y: 5, tile: 5 }] }]);
expect(r.ok).toBe(true);
```
- Failures print the tick, every map a bot is on as ASCII, and each
  bot's last messages.
- `flagstone test` type-checks the game (its `tsconfig.json`) before
  running tests, so wrong uses of module APIs fail early.
- The engine's own gameplay is checked with scenario tests too.
  Games write their own in `tests/`.

## Seeing the game

- `flagstone map render` rasterizes a map with a pure-JS PNG compositor (no
  browser needed). With `--effects all|<module ids>` it also runs the game's world and client modules headless and draws
  their effects: `--time HH:MM` (lighting), `--weather <id>` and `--ms n`
  (how long the world runs first, default 5000) set the scene.
- `flagstone screenshot` starts or attaches to a dev server, opens the real
  client in headless Chromium via Playwright, logs in as a test user and
  saves a PNG. Used to check UI and rendering. It takes `--as`,
  `--out`, `--url`, `--size`, `--scale`, `--wait-ms`, `--browser`, `--at`,
  `--press`, `--say` and `--clip`, and `--time HH:MM`, `--weather <id>` and
  `--command <admin line>` (repeatable) to set the scene first.
- The client page carries `data-state`, `data-self`, `data-floor`,
  `data-entities` and `data-names` (drawn entity names) on `#app`, for
  browser tests and tools, and `data-frame-ms`, `data-frame-p95` (the
  last 300 frames) and `data-frames`; `?stats` in the URL shows frame
  times in a corner.

## Capturing play

`flagstone capture <script> [dir]` starts a fresh dev server of the game (seed 1, in-memory database), logs a player in to the
real client in headless Chromium and runs a script against it:

```ts
import { capture } from '@flagstone-engine/cli';
export const fight = capture(async (c) => {
  await c.admin('lighting:time 10:00');
  const bob = await c.bot('bob');           // another player, @flagstone-engine/bots
  c.record({ fps: 10 });                    // the game view, as frames
  await c.player.walkTo(21, 25);            // clicks the tile, waits until there
  const rat = bob.find('Rat');
  if (rat !== undefined) await c.player.click(rat.x, rat.y); // fight it
  await c.waitFor(() => bob.find('Rat') === undefined, { message: 'the rat lives' });
  await c.stop('fight');                    // <out>/fight.gif
  await c.shot('after');                    // <out>/after.png
});
```

- `c.player` drives the browser with mouse and keys (`walkTo`, `click`,
  `press`, `hold`, `say`, `attribute`, `panel`, `button`); bots are the
  other players; `c.admin` runs admin commands.
- `c.player.button('shops:window', 'Buy')` clicks the first button in an open
  panel whose text contains the words: to buy, answer in a dialogue or build.
  `c.player.panel(id)` gives the panel's text. Without such a button the
  capture fails and lists the buttons there are.
- GIFs are encoded in the CLI (one palette per clip, only changed pixels
  per frame); `--webm <file>` also saves a video of the whole run with
  Playwright's recorder (needs its ffmpeg).
- A failed check, a `waitFor` that runs out, or a script error exits 1
  with TWC044, so a capture doubles as a test of real play: the browser
  tests run `examples/starter/captures/rat-fight.ts`, and `pnpm
  docs:screenshots` uses it for the README clip.
- Runs are in real time, so frames differ a little between runs; they
  are not compared with golden images.

## The authoring guide

`flagstone new` writes `AUTHORING.md` and a `CLAUDE.md` into the game
project. They explain, briefly and with examples: project layout, the
edit -> validate -> test -> look loop, how to add each kind of content, how
to write scripts and scenario tests, and where `flagstone docs` has the
reference. An agent should be able to build a small game from them alone.
`new` also writes `node_modules/.bin/flagstone`, a launcher for the
engine's CLI, so `npx flagstone <command>` works in the game folder.

## Starter template

`flagstone new` produces a small complete game on the RPG kit
(`kitRpg()`): two maps, a few items, one monster, a quest given by
dialogue, a sample skill and status, placeholder art and passing scenario
tests. An author edits a working game instead of starting empty.
