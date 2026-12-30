# Making My Game

This folder is a complete, small Flagstone game: a village with an elder,
a forest east of it with rats, and a quest the elder gives by dialogue
(bring her 3 rat tails, get 25 gold and a potion). It runs on the RPG kit:
stats, inventory, combat, NPCs, chat, flags, quests, dialogue, skills,
shops, trade, parties, guilds and PvP. Change it into your game step by
step, keeping it valid and its tests passing.

Run every command in this folder as `npx flagstone <command>`. Every
command takes `--json` (machine-readable output) and `--help`, and exits
non-zero on failure. Everything below is also in the generated reference:
`npx flagstone docs` lists its topics.

## The loop

1. **Edit** files in `content/`, `scripts/`, `map-scripts/` or the config.
2. **Validate**: `npx flagstone validate`. Every problem has a code, a
   file and line, and a fix. `npx flagstone docs errors <code>` explains
   a code.
3. **Test**: `npx flagstone test` type-checks the TypeScript
   (`tsconfig.json`), then plays the scenarios in `tests/` headless
   (`npx flagstone test game` runs files matching `game`).
   `console.log` in tests and scripts shows in its output.
4. **Look**: `npx flagstone map ascii <map>` (collision and entities as
   text), `npx flagstone map render <map> --out map.png`, and
   `npx flagstone screenshot --out shot.png [--at x,y,0,mygame:forest]`
   (the real browser client). `npx flagstone capture <script>` plays a
   script (you in the browser, bots as other players) and saves PNGs and
   GIFs; a failed check exits 1 (`npx flagstone capture --help`).
5. **Play**: `npx flagstone dev` and open the printed URL (two tabs for
   two players). It reloads content, scripts, map tiles and placed
   entities when you save, and rebuilds the world when a map's size,
   floors, layers or tilesets change. The same server has a live visual
   editor at `/editor/` for people (`/editor/?name=ann`): what they paint
   reaches players at once and is written to the same files, so anything
   done there can be done here too. If a person edits while you work, run
   `git diff` before you change a file they may have touched.

## Layout

```
flagstone.config.ts     game id, tile size, start map and position, player sprite, modules
content/
  tilesets/<name>.tileset.json + .png   tiles and their properties (blocksMove, ...)
  sprites/<name>.sprite.json + .png     frame size and named animations
  maps/<name>/map.json                  size, floors, layers, tilesets
  maps/<name>/entities.json             placed things: spawn points, portals, triggers, NPC spawners
  maps/<name>/chunks/                   the tiles (written by the map tools)
  items/ npcs/ loot_tables/             module content (one object per file, or an array with "id"s)
  dialogues/ quests/ skills/ statuses/ shops/
scripts/*.ts             game logic called from content (defineScript)
map-scripts/*.ts         scripts that build maps (run with `map script`)
tests/*.test.ts          scenario tests
modules/<id>/            game-local modules, if you add any (`module new`)
data/                    database and generated files; not part of the game
```

**Players can read** all of `flagstone.config.ts`, a module's `shared.ts` and
`client.ts`, map `properties`, and all content except loot tables, dialogues
and shops: they are in the browser's files. Never put passwords, answers or
secret rules there. `scripts/` and a module's `server.ts` stay on the server.

**IDs.** Every object has the ID `mygame:<name>`. The name is the file
name (`content/npcs/rat.json` is `mygame:rat`, `content/sprites/rat.sprite.json`
is `mygame:rat`), or the `"id"` field inside an array file
(`content/items/items.json` holds `mygame:potion` and others). Types have
separate ID spaces: an NPC and a sprite can share a name.

## Content

`npx flagstone docs content` lists every content type and its fields;
`npx flagstone content list` shows what the game has;
`npx flagstone content show npcs rat` shows one object with defaults.
Start new objects from existing ones:

```
npx flagstone content new npcs wolf --from rat --set '{"name":"Wolf","level":3}'
npx flagstone content new loot_tables wolf --from rat
```

`content new` checks the result and refuses to leave a broken file.

### Art: tilesets and sprites

Tiles are `tileSize` pixels square (the config). Keep art packs as you got
them in `art-source/` (git ignores it), import from there, and add each pack
to `CREDITS.md`:

```
npx flagstone art inspect art-source/forest.png      # grid, palette, and a contact sheet
npx flagstone art tileset art-source/forest.png --name forest --blocking 4-7 --opaque 8
npx flagstone art inspect art-source/wolf.png --frame 32x32
npx flagstone art sprite art-source/wolf.png --name wolf --frame 32x32 --anims 'idle=0;walk=0-2@150'
```

Art packs that ship one PNG per animation can be joined into one sprite:
`npx flagstone art sprite Wolf_Idle.png Wolf_Walk.png --name wolf --frame
32x32` makes animations `idle` and `walk` and prints where each sheet's
frames start. `--anchor 0.5,0.6` sets the point of the frame that stands
on the tile, for a small figure drawn mid-frame (default: bottom centre).
When a sheet's rows face other ways than south, west, east, north, say
so: `--directions south+east,west,north,-` (+ joins two directions, -
skips a row) adds `walk_south`, `walk_west`, ... from the right rows;
`--ms 200` sets the frame time. For a big sheet of small tiles,
`art inspect <png> --region 0,0,24,12` draws a block of cells larger.

`art inspect` writes `data/art/<name>.contact.png`: the image enlarged
with every cell numbered. Look at it to pick tile and frame numbers.
Without `--anims`, a sprite sheet with 4 rows becomes south, west, east and
north animations (`walk_south`, `idle_north`, ...), and one row becomes
`idle` (frame 0) and `walk` (the row). A character sprite needs `idle` and
`walk`. Items share a sheet and pick a frame with `"animation"`.

The template's placeholder art is in `content/tilesets/placeholder-tileset.png`
(12 tiles: grass, dirt, sand, floor, wall, water, tree, door, stairs up,
stairs down, portal, roof) and `content/sprites/placeholder-*.png`.

### Maps

A map's cells hold tiles. Name a tile as `<tileset>/<index>` (e.g.
`placeholder/4`, the index from the `art inspect` contact sheet) in map
scripts and map commands. Underneath, a map stores global IDs: 0 is
empty, the first tileset in the map's `tilesets` list has IDs `1` to
`count`, the next starts after it (`map info <map>` lists each tileset's
first ID). Two ways to make a map:

- **A map script** (best for a whole map): see `map-scripts/world.ts`. It
  builds both maps. Change it, delete the maps it made from
  `content/maps/`, and run `npx flagstone map script map-scripts/world.ts`.
  `b.newMap(name, { width, height, tilesets, layers })` (or `b.map(name)`
  for an existing one) gives a map editor with `set(x, y, tile)`,
  `fill(tile)`, `floodFill(x, y, tile)`, `rect(x, y, w, h, tile,
  { outline? })`, `line(x1, y1, x2, y2, tile)`, `room(x, y, w, h, { floor,
  wall, doors? })`, `scatter(tile, { count, seed, onTile?, area? })`,
  `stamp(prefab, x, y)`, `place(entity)`, `removeEntity(id)`, `get(x, y)`
  and `blocked(x, y)`. Each takes an optional `{ floor, layer }` last.
- **Map commands** (best for small edits):

```
npx flagstone map new cave --size 30x20 --tilesets mygame:placeholder --fill 4
npx flagstone map rect cave 0 0 30 20 5 --outline
npx flagstone map place cave portal 1 10 --id to_town --props '{"to":{"map":"mygame:town","x":21,"y":9}}'
npx flagstone map check            # unreachable areas, blocked entities, bad portal targets
```

The template's maps come from `map-scripts/world.ts`: running it again
rebuilds them and drops anything placed with map commands. Either keep
changing the script (its tile constants are the placeholder tileset's
global IDs), or stop running it once you edit with commands.

Placed entity types (`npx flagstone docs entities`): `spawn_point`,
`portal` (`to: {map, x, y}`), `stairs`, `trigger` (`onEnter`: a script
ID), and module ones such as `npc_spawner` (`npc`, `count`, `radius`,
`respawnMs`). Put a portal tile under each portal so players see it.

`map.json` settings (set them in a map script with `map.props({...})`):

- `persistence: { entities, tiles }`: what the map keeps across restarts.
  `entities`: ground items and built objects; `tiles`: tiles players
  built (needed by the building module). Off by default: the map is as
  its files say after a restart. `npx flagstone admin instance reset
  <map>` forgets what a map kept.
- `instancePolicy`: `shared` (default, one copy for everyone), `perParty`
  (each party gets its own copy: dungeons) or `perPlayer` (each player:
  houses). Private copies have their own NPCs and close a while after
  the last player leaves (`instances` module config `emptyLifetimeMs`).

### NPCs, items and loot

- `content/npcs/<name>.json`: `name`, `sprite`, `faction`, `level`,
  `bonus` (stats), `xp`, `loot` (a loot table ID), `behaviour` (wander,
  leash, fightsBack). Factions are in the config (`monsters` attack
  players). An NPC appears in a map through an `npc_spawner`.
- `content/items/*.json`: `name`, `sprite` + `animation`, `stackable`,
  `slot` and `modifiers` for equipment, `onUse` (a script ID), `value`.
- `content/loot_tables/*.json`: `rolls` from weighted `entries`, plus
  `always` (with a chance) and `currency`.

`npx flagstone docs module npc` (or any module ID) shows every field, the server API with exact types, and the
module's rules. Balance: `docs module stats` gives how health and attack
grow with level (`base + perLevel * (level - 1) + ...`), and `docs module
combat` the damage formula. Try fights in a test before settling numbers.

### Dialogue and quests

The elder is the example: `content/dialogues/elder.json` names her NPC
(`"npc": "mygame:elder"`), so talking to her (click her, or `E` next to
her; bots send `dialogue:talk {entity}` from at most 2 tiles away, the
dialogue config's `range`) opens it. Talking counts for a quest's
`talk` objective before the dialogue picks its `start` node, so a
`start` entry with `{ "quest": id, "is": "ready" }` sees it.

- A dialogue has `nodes`: each says `text` (`{player}`, `{speaker}` are
  filled in) and offers `choices` (`text`, `if`, `do`, `to`). A node
  without choices shows Continue (with `next`) or Goodbye. `start` (and
  any `to`/`next`) is a node ID or a list `[{ "if": [...], "to": "x" },
  { "to": "fallback" }]`: the first whose conditions hold.
- Conditions (`if`): `{ "quest": id, "is": "none" | "active" | "ready" |
  "done" }`, `{ "canStart": quest }`, `{ "flag": name, "is" | "min" }`,
  `{ "item": id, "count" }`, `{ "currency": n }`, `{ "level": n }`,
  `{ "script": id }` (returns true or false); any takes `"not": true`.
- Actions (`do`): `startQuest`, `completeQuest`, `setFlag` / `addFlag`,
  `give` / `take` (items), `currency`, `xp`, `openShop`, `script`.
- `content/quests/<name>.json`: `name`, `description`, `stages` (each
  with `objectives`, all needed): `{ "kill": npc, "count" }`,
  `{ "collect": item, "count" }` (taken at turn-in unless `"take":
  false`), `{ "talk": npc }`, `{ "reach": { "map", "x", "y", "radius" } }`,
  `{ "flag": name, "count" }`, `{ "custom": key, "count", "text" }`
  (scripts call `quests.progress`). Then `requires` (level, quests,
  flags), `rewards` (xp, currency, items, flags), `autoComplete`,
  `repeatable`, `onStart` / `onComplete` scripts. A quest is `ready`
  when its last stage is complete; a dialogue's `completeQuest` (or
  `quests.complete`) turns it in. Players see a tracker and a log (`L`).
- Flags (`flags` module) are saved per-character numbers for anything
  else a story needs to remember: `ctx.use('flags').set(player,
  'mygame:met_elder')`, and `flag` conditions in dialogue.

### Skills and statuses

`content/skills/<name>.json`: `name`, `icon` (sprite + animation),
`cost` (`{ "mana": 8 }`), `cooldownMs`, `castMs` (moving interrupts it),
`range`, `targeting` (`self`, `entity`: the combat target, `tile`,
`direction`), `shape` (`{ "type": "single" }`, `{ "type": "circle",
"radius": 2 }`, `line` or `cone` with `length`), `affects` (`enemies`, `allies`, `all`),
`projectile` (`sprite`, `animation`, `speedMs` per tile: it flies there
and stops at walls), and `effects`: `{ "damage": n, "scale": 0.5,
"stat": "intellect" }`, `{ "heal": n }`, `{ "status": id, "chance" }`,
`{ "removeStatus": id }`, `{ "teleport": true }`, `{ "summon": npc, "count" }`,
`{ "script": id }`. `requires` names a script that may refuse the skill
before it costs anything (return a code such as `no_water`, or nothing to
allow it), and `refusals` the line shown per code (`{ "no_water": "You need
to stand near water." }`). `learnAtLevel` teaches it on level-up. Players start
with the config's `skills: { startingSkills: [...] }` (in `kitRpg({ skills:
{ startingSkills: ['mygame:firebolt'] } })`), use them with keys 1-9 (hold
to aim at a tile), and drag them from the skill book (`K`). Bots send
`skills:use {skill, entity?, x?, y?}`.

`content/statuses/<name>.json`: `name`, `icon`, `durationMs`,
`stacking` (`refresh`, `stack` + `maxStacks`, `ignore`), `modifiers`
(stat changes while it lasts), `periodic` (`everyMs`, `damage` or
`heal`), `prevents` (`move`, `cast`).

The placeholder item sheet has `bolt`, `frost`, `heal` and `venom`
frames for skill icons and projectiles. The template's Firebolt
(`content/skills/firebolt.json`, every player starts with it) may set
its target Burning (`content/statuses/burning.json`); start new ones
from them with `content new skills <name> --from firebolt`. A complete skill:

```json
{
  "name": "Firebolt",
  "icon": { "sprite": "mygame:items", "animation": "bolt" },
  "cost": { "mana": 8 },
  "cooldownMs": 2000,
  "range": 6,
  "projectile": { "sprite": "mygame:items", "animation": "bolt", "speedMs": 70 },
  "effects": [{ "damage": 6, "scale": 0.5 }]
}
```

### Shops

`content/shops/<name>.json`: `name`, `stock` (`item`, `price` (default:
the item's `value`), `count` + `restockMs` for limited stock), `buys`
(`all`, `none`, or `{ items, tags }`), `sellRate` (what it pays: value x
0.5). A shopkeeper is an NPC with a dialogue whose choice does
`{ "openShop": "mygame:general" }`. Players buy, sell from the bag and
buy back what they sold.

### Players together

Trade (`T` near a player), parties (`P`: shared kill XP and loot, `/p`
chat), guilds (`G`, `/gu` chat) and PvP need no content. PvP is decided
per map (`kitRpg({ pvp: { mode: 'duel', maps: { 'mygame:arena': 'on' } } })`)
and by `pvp_zone` map entities (`props: { mode: 'off' | 'duel' | 'on',
width, height }`): a safe town, an arena. `docs module pvp` has the rest.

### Building

On a map with `persistence: { tiles: true, entities: true }` players build
what `content/buildables/*.json` offers (`{ "name", "tile": { "tileset",
"index", "layer" } }` or `{ "name", "object": { "sprite" } }`, with a
`cost` of items) from the build window (`U`). `building_plot` map
entities (`props: { width, height, name }`) are areas a player claims
and shares; `kitRpg({ building: { requirePlot: true } })` allows building
only there. `docs module building` has the rest.

### Light, weather, particles and sound

Four optional modules, each usable alone; add them after the kit in
`flagstone.config.ts`:

```ts
import { audio } from '@flagstone-engine/audio';
import { lighting } from '@flagstone-engine/lighting';
import { particles } from '@flagstone-engine/particles';
import { weather } from '@flagstone-engine/weather';
// modules: [...kitRpg({...}), [lighting, { startTime: '18:00' }], [particles, {}], [weather, {}], [audio, {}]]
```

- Lighting: day and night (`dayLengthMs`, `startTime`). Map property
  `"lighting": { "ambient": "#181420" }` makes a dark cave, `"none"` an
  always bright map. Lights: `npx flagstone map place <map> light 5 4
  --props '{"radius":4,"color":"#ffd9a0","flicker":0.3}'`, or a tileset
  tile's `"properties": { "light": { "radius": 3 } }`.
- Particles: `content/particles/<name>.json` (`rate`, `lifetimeMs`,
  `speed`, `gravity`, `size`, `colors`, `blend: "add"` for fire); steady
  on a map with `map place <map> emitter x y --props
  '{"particles":"mygame:smoke"}'`, or in bursts on events with `"on": [{
  "event": "combat:hit", "at": "target" }]`.
- Weather: `content/weather/rain.json` (`precipitation`, `fog`,
  `ambient`, `sound`); map property `"weather": "mygame:rain"` or `{
  "kinds": [{ "id": "clear", "weight": 3 }, { "id": "mygame:rain",
  "weight": 1 }], "changeEveryMs": 300000 }`.
- Sound: `content/sounds/<name>.json` with the file next to it (`{
  "file": "hit.wav", "on": [{ "event": "combat:hit", "at": "target" }] }`);
  map property `"music": "mygame:theme"`. Players set volumes with `O`.

Map properties go in `map.json` under `"properties"` (or the editor's map
settings). Look at them without a browser: `npx flagstone map render
town --effects all --time 22:00 --weather mygame:rain --out night.png`;
in the game: `npx flagstone screenshot --time 22:00 --weather
mygame:rain`. `docs module lighting` (and the others) has the rest.

## Scripts

Game logic lives in `scripts/*.ts`. A script is declared with
`defineScript(id, (ctx, args) => ...)` and exported; content names it by
ID. A trigger's `onEnter` passes `{ entity, trigger }`: the entity that
stepped on it (an `EntityId`) and the trigger's `id` from `entities.json`
(a string). An item's `onUse` passes `{ user, item, slot }`: the user's
`EntityId`, the item ID and the bag slot. Declare them as the type
argument of `defineScript`.

```ts
import type {} from '@flagstone-engine/inventory/shared'; // makes ctx.use('inventory') typed
import type { EntityId } from '@flagstone-engine/schema';
import { defineScript, PlayerControlled } from '@flagstone-engine/sim';

export const shrine = defineScript<{ entity: EntityId; trigger: string }>('mygame:shrine', (ctx, { entity: id }) => {
  if (ctx.instance.entities.get(id, PlayerControlled) === undefined) return; // NPCs walk on triggers too
  ctx.use('inventory').give(id, 'mygame:potion', 1);
});
```

- `ctx.use('<module>')` is a module's server API; `ctx.has('<module>')`
  says whether it is enabled. `npx flagstone docs module <id>` prints
  the API's TypeScript interface (inventory: `give`, `take`, `count`,
  `addCurrency`; chat: `system`; stats: `heal`, `resource` returns
  `{ current, max }`; ...). Add `import type {} from
  '@flagstone-engine/<module>/shared'` to a file so `ctx.use` is typed there.
- `ctx.instance` is the map instance the script runs in (its
  `entities`), `ctx.rng` is the random source and `ctx.tick` the time.
  Scripts must be deterministic: no `Math.random`, no `Date`.
- `scripts/potions.ts` is the potion's `onUse`.
- State a script keeps in module-level variables lasts until the server
  restarts and is shared by every instance of a map. To remember
  something per character, use flags (`ctx.use('flags')`), quest state
  (`ctx.use('quests').state(player, id)`) or items.
- Scripts named by dialogue (`script` conditions and actions) get
  `{ player, speaker, dialogue, args }`; quest `onStart` / `onComplete`
  get `{ entity, quest }`; skill `script` effects get `{ caster, skill,
  x, y, floor, targets }`, and a skill's `requires` gets `{ caster, skill,
  x, y, floor, target }`.

## Scenario tests

Tests play the real game headless with bots. See `tests/game.test.ts`.

```ts
import { fileURLToPath } from 'node:url';
import { scenario } from '@flagstone-engine/testkit';
import { expect } from 'vitest';

const game = fileURLToPath(new URL('..', import.meta.url));

scenario('a player can reach the forest', async (t) => {
  const world = await t.startGame(game);           // { seed } makes random things repeatable
  const alice = await world.bot('alice');          // logs in at the start position
  await alice.intent('core:moveTo', { x: 22, y: 9, floor: 0 });  // onto the portal
  await alice.waitFor(() => alice.mapId() === 'mygame:forest', { what: 'the forest' });
});
```

- **World**: `world.advance({ ticks | ms | seconds })`,
  `world.ascii(floor?, map?)` (a map as text), `world.instance(map?)` (a
  running map instance and its `entities`),
  `world.server.modules.use('<module>')` (the same API as in scripts, to
  set up or check state), `world.command(line)` (an admin command, run at once, not awaited, e.g.
  `teleport alice 5 5` or a module's `stats:set alice health 10`; it
  returns `{ ok, output }`), `world.restart()` (persistence). To put an
  NPC somewhere: `world.command('npc:spawn mygame:rat 5 5 0 mygame:forest')`
  or `npc.spawn(world.instance('mygame:forest'), 'mygame:rat', { x: 5, y: 5,
  floor: 0 })` with `npc = world.server.modules.use('npc')`.
- **Bot**: `moveTo(x, y)` (walks a path, retrying when someone blocks
  the way; `{ok: true}` on arrival, `{ok: false, code: 'stopped'}` if it
  ended elsewhere, e.g. through a portal), `step(dir)`, `intent(name, data)` (any intent, e.g.
  `combat:target`, `inventory:pickUp`), `self()`, `entities()`,
  `find(name)`, `see(id)`, `mapId()`, `heard()` (chat lines), `say(text)`,
  `events()`, `waitFor(predicate)`, `command(line)` (an admin command as
  this bot's account, which needs the admin role). A player with a slow
  connection: `world.bot('alice', { delayTicks: 2 })` holds everything
  `alice` sends and gets for 2 ticks each way (200 ms there and back).
- **Editor**: `world.editor('ann')` joins like the live editor:
  `edit(ops)` (the same operations as `map` commands), `undo()`,
  `others()`, `query('players')`. Use it to test that a change made while
  people play reaches them.
- A failed scenario prints the tick, every map a bot is on, and each
  bot's last messages.
- Module intents and events: `npx flagstone docs module <id>`. Typed
  module APIs in tests: `world.server.modules.use('<module>')` (XP:
  `use('stats').xp(id)` and `.level(id)`; quest state: `use('quests').state(id, quest)`).

## Modules

The config enables the RPG kit: `kitRpg({ ... })` returns every module
with its default config. Give a module's ID to replace its config
(`kitRpg({ inventory: { bagSlots: 30 } })`; the whole config, not merged)
or `false` to leave it out (`kitRpg({ pvp: false })`). Each module adds
content types, placed entity types, intents and client UI. `npx
flagstone docs modules` lists the enabled and available ones. For logic that does
not fit a script, `npx flagstone module new <id>` scaffolds a game-local
module with an example intent, event and test.

## When something fails

- Read the code, location and fix in the message; `npx flagstone docs
  errors <code>` explains it.
- `npx flagstone validate --json` for every problem at once.
- A failing scenario prints what the bot was waiting for; `world.ascii()`
  and `world.describe()` show the world in a test.
