# 03 - Content and maps

A game is a folder. Everything in it is text (JSON, TypeScript, CSS) or
images. This document defines that folder.

## Game project layout

```
my-game/
  flagstone.config.ts     project settings and enabled modules
  content/
    tilesets/              <id>.tileset.json + <id>.png
    sprites/               <id>.sprite.json + <id>.png
    maps/<mapId>/          map.json, chunks/, entities.json
    <type>/                one folder per content type added by modules,
                           e.g. items/, npcs/, skills/, quests/, dialogues/
  scripts/                 TypeScript: hooks and custom behaviour
  modules/                 game-local modules (optional)
  ui/                      theme.css, custom panels
  tests/                   scenario tests (bots)
  assets-private/          git-ignored source art
  data/                    git-ignored runtime data (SQLite file, logs)
```

## Project config

`flagstone.config.ts` exports `defineGame({...})`:

- `id`, `name`, `version`
- `tileSize`: any positive integer; all tilesets use it
- `tickRate` (default 20), `viewRadius` in tiles, `allowDiagonal`
- `minTiles` `{across, down}` (default 12 each): the fewest tiles a screen
  shows. The browser zooms by whole numbers and picks the largest zoom that
  still shows both. It never goes below 1, so a window smaller than
  `minTiles` x `tileSize` pixels shows fewer: 1280 px holds 40 tiles of
  32 px at most. Larger windows can show more than asked. Characters
  further than `viewRadius` tiles away are not sent, and map tiles only
  a little past it, so `flagstone validate` warns when `minTiles` is wider
  than `viewRadius` reaches (2 x `viewRadius` + 1 tiles). Set `viewRadius`
  to at least half of `minTiles`; a larger one sends more to each player
- `mapText` `{names, floating}` (default 10 and 11, new games start with 12
  and 13): the size of names over characters and items, and of damage, speech
  and other floating text, in screen pixels at every zoom. Larger names
  overlap more in crowds; `decorate` can shorten, hide or move them
  (`05-modules.md`). `mapText.aboveDark` (default `none`, new games start with
  `own`) draws text above darkness and weather, and above a game's own
  `screen` effects: `own` lifts the player's name and bars, those and the ring
  of a target, and floating text. `all` lifts every name, so players see who
  stands in the dark. What a roof or a hidden floor covers stays covered;
  treetops of the same floor don't cover lifted text
- `windowButtons` (`touch`, `always` or `never`; default `touch`): when the
  page shows a row of buttons along its top, one for each window that has a
  key (bag, skills, quest log and so on). `touch` means screens used with a
  finger, where nothing else opens those windows
- `uiTextScale` (1 to 1.5, default 1; 1.25 in a new game): the size of the text
  in windows and HUD elements, which is 9 to 14 px at 1. Item and skill slots,
  the line at the bottom of the page and the login page keep their size, and so
  does text on the map
- `startMap`, `startPosition`
- `modules`: list of `[module, config]`; each config is validated by the
  module's `configSchema`
- `server`: port, `saveIntervalMs`, registration open/closed,
  `sessionDays`, `loginLimit` `{perAccount, perIp, windowMs}`,
  `registerPerIpPerHour`, `maxCharacters` (default 5), `lingerMs`
  (default 10 000)
- Runtime data lives in the game's `data/` folder, never committed: the
  database `data/<id>.db`, backups in `data/backups/`, and `admin.json`
  while `flagstone dev` runs

**Everything in this file is public.** The browser build imports the whole
config, so every setting of every module, and the comments in the source map,
can be read by any player. Never put a password, a key, the answer to a riddle
or a secret rule in it. What stays on the server and what does not:
[10-security.md](10-security.md#what-players-can-read).

## IDs and references

- Every content object has an ID of the form `namespace:name`, lowercase,
  `[a-z0-9_-]`, e.g. `starter:rusty_sword`. The game's namespace is its `id`.
- IDs are stable forever once a world has saved data. Renames need a
  migration entry (`content/migrations.json`: old ID -> new ID).
- Schemas declare references with `ref('items')`. Validation checks every
  reference resolves.

## Content files

- One object per file: `content/items/rusty_sword.json` defines
  `starter:rusty_sword`. A file may instead hold an array for bulk data;
  each object then has an `id` (`rusty_sword` or `starter:rusty_sword`).
- JSON only (with `$schema` pointing at the generated JSON Schema so editors
  autocomplete). No YAML, to keep one parser and exact error positions.
- Content types are registered by modules (`contentTypes`), each with a zod
  schema. The core registers only `tilesets`, `sprites`, `maps`.
- Behaviour is attached by script ID: a data field such as
  `"onUse": "starter:drink_potion"` names a script registered in `scripts/`.

## Scripts

```ts
// scripts/potions.ts
import { defineScript } from '@flagstone-engine/sim';

export const drinkPotion = defineScript<{ user: number }>('starter:drink_potion', (ctx, { user }) => {
  if (ctx.has('stats')) ctx.use('stats').heal(user, 30);
});
```

- Scripts are registered by ID and referenced from data. Every `.ts` file
  under `scripts/` is loaded; each exported `defineScript` counts. Content
  fields that name a script use `scriptRef()`, and `validate` checks them.
- A trigger's `onEnter` script gets `{ entity, trigger }`.
- `ctx` exposes the core services, and the public API of every enabled
  module through `ctx.use('<module>')`, fully typed.
- Scripts run inside the tick and must follow the determinism rules.

## Tilesets

`<id>.tileset.json`:

- `image`, `columns`, `count`, optional `margin` and `spacing`
- `tiles`: sparse map of tile index -> properties:
  - `blocksMove`, `blocksSight` (booleans)
  - `moveCost` (multiplier, default 1)
  - `animation`: list of `{tile, ms}`
  - `tall`: draws in the y-sorted pass, anchored at its base tile
  - `tags`: free strings for modules (e.g. `water`, `safe_zone`)
  - `properties`: values for modules, by key (`light`, `particles`); an
    enabled module that owns a key checks its value (TW1077)

A tile on a map is referenced as a global tile ID resolved through the map's
tileset list (same idea as Tiled, to make import lossless).

Sound files (`.wav`, `.ogg`, `.mp3`) anywhere under `content/` are
assets: a content field declared with `fileRef()` names one relative to
its JSON file (`"file": "hit.wav"`), `validate` reports a missing one
(TW1078), and the server serves them under `/game/assets/`.

## Sprites

`<id>.sprite.json`: `image`, `frameWidth`, `frameHeight` (any size, not tied
to `tileSize`), `anchor` (default bottom-centre), and `animations`:
`name -> {frames, ms, loop}` with optional per-direction variants
(`walk_north`, ...). Required animation names for characters: `idle`, `walk`.

## Maps

```
content/maps/<mapId>/
  map.json        metadata
  chunks/<floor>/<cx>_<cy>.json
  entities.json   placed entities
```

`map.json`:

- `width`, `height` in tiles (up to 4096 x 4096), `floors` (list of floor
  numbers, 0 = ground; negatives are underground)
- `tilesets`: ordered list of tileset IDs
- `layers`: ordered list of `{id, pass}` where `pass` is `ground`, `sorted`
  or `overhead`
- `instancePolicy` (default `shared`): which running copy of the map a
  player entering it gets; see "Instance policies" below
- `persistence`: `{entities: boolean, tiles: boolean}` (default both false)
- `properties`: free-form, schema-extended by modules: a key an enabled
  module owns (`lighting`, `weather`, `music`) is checked against its
  schema (TW1076). All `properties` are sent to every player who enters the
  map, so keep secrets out of them

Chunk file: for each layer, a 32x32 grid of tile IDs written one row per
line so diffs and hand edits are readable. Missing chunk files are empty.

`entities.json`: list of `{id, type, x, y, floor, props}`. Types are
registered by the core (`spawn_point`, `portal`, `stairs`, `trigger`) and by
modules (`npc_spawner`, `shop_keeper`, ...), each with a props schema. A
type no enabled module defines is ignored with a warning (TW1017), so a
game still runs with a module switched off; a near miss of a known type
(`portl`) is an error. Entities with the core `Unsaved` component (NPCs)
are never saved with the instance.

### Persistence of world changes

- `persistence.entities`: entities with any `persist: true` component in
  this map's instances are saved (ground items, placed objects). Modules
  decide lifetimes (for example ground items decay).
- `persistence.tiles`: the instance's tile override layer is saved. Used by
  building/housing modules and by live editing of a single instance.
- Characters persist regardless.
- Saved state belongs to one instance (`map#instance`). A shared instance
  restores it at boot; a private instance when it is created again (its
  policy gives the same key) and saves it when it is released. The admin
  command `instance reset <map> [instance]` forgets it.
- A save writes only the tiles and entities that changed since the last
  one, so its cost follows the changes, not the size of the map
  (`docs/performance.md`, "Saves").

### Instance policies

A map template runs as one or more instances. `instancePolicy` names
who shares one. Portals to another map, admin teleports to another map
and logins ask the map's policy for an instance key; a portal within the
same map keeps the entity in its instance.

- `shared` (core): one instance for everyone.
- `perParty`, `perPlayer` (the `instances` module): a party's or a
  character's own copy, released when it has been empty for a while.
- Modules add policies: they declare them in `defineModule({
  instancePolicies })` and provide them with `ctx.instancePolicy` (05).

A policy can turn an entity away. A portal then does nothing, and the
`teleport` command fails and says so.

A name no enabled module provides is a warning (TW1075) and the map runs
shared; a near miss of a known name (`perPary`) is an error.

## Authoring maps without a GUI

An AI agent cannot paint. The CLI provides map tools that operate on the files:

- `flagstone map new <id> --size 64x64 --floors 0,1`
- `flagstone map fill|rect|line|stamp ...` for bulk edits
- `flagstone map script <file.ts>` runs a TypeScript map-building script
  against a `MapBuilder` API (rooms, corridors, scatter, prefabs)
- `flagstone map ascii <id> --floor 0` prints a legend-keyed text view,
  including collision
- `flagstone map render <id> --floor 0 --out map.png` rasterizes the map so
  the author can look at the picture
- `flagstone map check <id>` reports unreachable areas, portals with no
  target, spawners on blocked tiles
- `flagstone map place|remove` adds or removes a placed entity, and
  `flagstone map info <id>` prints size, floors, layers, tile ID ranges
  and entities

Every map tool takes `--dir`, `--json` and, for edits, `--dry-run`. Tiles
are given as a global tile ID or `<tileset>/<index>`.

**Prefabs** (`content/prefabs/`) are small reusable map fragments (a house,
a tree cluster) stamped by ID.

## Tiled import

`flagstone import-tiled <file.tmj> --as <name>` converts orthogonal Tiled
maps saved as JSON: tile layers, tilesets (`.tsj` or embedded, including
per-tile properties and animations), and object layers (mapped to placed
entities by object class). Layer naming convention selects floor and pass:
`f1/sorted/walls` (group names count as prefixes). Tile properties
`blocksMove`, `blocksSight`, `moveCost`, `tall` and `tags` are read.
Unsupported features produce warnings (TW1063-TW1067), never silent loss.
A placed entity takes its type from the object's class, its ID from the
object's name, and its `props` from the custom properties.

## Validation

`flagstone validate` loads the whole project and reports every problem.
Each problem has: a stable code (`TW1042`), severity, file path, JSON
pointer or line, a one-sentence explanation and, where possible, a suggested
fix (e.g. the closest matching ID). `--json` emits the same list for tools.
The server refuses to start on validation errors.

## Hot reload

In `flagstone dev`, changed content files are re-validated and swapped into
the running world when safe (item stats, NPC definitions, dialogue, map
tiles). Changes that cannot be applied live report "restart required".

Swapped live: tilesets, sprites, prefabs, module content, scripts, map
tiles, placed entities (`entities.json`: modules follow with
`ctx.onPlacedChanged`) and `map.json` settings other than the map's shape;
open pages reload. A walker on a tile that becomes blocking is moved to
the nearest free tile. The map's shape (size, floors, layers, tilesets),
added or removed maps and the config need a new world: `flagstone dev`
rebuilds it. Live edits from the editor take the
same path. `--no-watch` turns hot reload off.
