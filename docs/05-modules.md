# 05 - Modules

Every RPG system is an optional module. The core knows about maps, entities,
movement, networking, persistence and nothing else. If a feature can be a
module, it must be.

## Anatomy

```
modules/inventory/
  package.json
  src/
    shared.ts    ids, component + content + intent + event definitions (runs everywhere)
    server.ts    systems, intent handlers, admin commands, public server API
    client.ts    UI panels, key bindings, render hooks, client-side API
    editor.ts    optional: custom editor panels
  test/          unit + scenario tests
  README.md      what it does, config, content types, API, events
```

```ts
// shared.ts
export const inventoryModule = defineModule({
  id: 'inventory',
  version: '0.1.0',
  dependsOn: [],
  optionalDependsOn: ['stats'],
  configSchema: z.object({ bagSlots: z.number().int().default(20) }),
  components: { Bag, Equipment, GroundItem },
  contentTypes: { items: ItemSchema, loot_tables: LootTableSchema },
  serverOnlyContent: ['loot_tables'], // never sent to browsers
  entityTypes: { },
  intents: { move: MoveIntent, drop: DropIntent, pickUp: PickUpIntent, use: UseIntent },
  events: { itemAdded: ..., itemRemoved: ..., itemUsed: ... },
});
```

- `server.ts` exports `inventory = defineServer(inventoryModule, (ctx) => {...})`
  (from `@flagstone-engine/server`) which registers systems and handlers and
  returns the module's **public API** (e.g. `give(entity, itemId, count)`),
  reachable by other modules and scripts as `ctx.use('inventory')`.
- `client.ts` does the same for the browser with `defineClient` from
  `@flagstone-engine/client`.
- Bundling takes `shared` + `client` for browsers and `shared` + `server`
  for Node: the package exports the same name from both, chosen by the
  `browser` export condition, so the config imports a module once. What is in
  `shared.ts`, `client.ts` and the module's settings in the config is
  therefore public. Secrets belong in `server.ts` or the module's store, and
  a content type that players must not read in `serverOnlyContent`
  ([10-security.md](10-security.md#what-players-can-read)).
- The package also exports `./shared`, `./server` and `./client`. Other
  modules and scripts import definitions and API types from
  `@flagstone-engine/<module>/shared` (`import type { StatsApi } from
  '@flagstone-engine/stats/shared'`), which also brings the typed
  `ctx.use('<module>')` into scope. Entry files do not re-export `shared`.
- Besides registration, the server context offers `content(type)`,
  `placed(entityType)`, `runScript`, `players()`, `findPlayer(name)`,
  `character(idOrName)` (a character who may be offline),
  `notify(event, data, to)` (send an event to some players now),
  `guard(check)` (refuse any intent, e.g. while dead) and
  `guard(PlaceIntent, (instance, entity, data) => code)` (refuse one intent
  by its validated data, e.g. building on a road; a guard
  that throws refuses the intent with `guard_failed` and is logged),
  `command({ name: 'loop:plan', role: 'player', aliases: ['plan'], ... })`
  (`/loop:plan`, and `/plan` for short), `onPlayerEnter` /
  `onPlayerLeave`, `store`, `savedStore` and `log`.
  `store` and `savedStore` are the same key-value store: `store` writes at
  once, `savedStore` with the next save, together with characters and
  maps. Use `savedStore` for a record that belongs to something in the
  world (an item taken, a tile built), so that a crash keeps both or
  neither. Entities a
  module spawns that must not be saved with the map get the core
  `Unsaved` component (NPCs; spawners make them again).
- Live world: `placed(type)` is a live list, and
  `onPlacedChanged(type, ({added, removed, updated}) => ...)` follows live
  edits and hot reload of placed entities (npc spawners spawn and despawn).
  `contentUsers(type, (id) => descriptions)` tells the live editor what
  uses a content object, so it refuses to remove it. A module declares
  instance policies in `defineModule({ instancePolicies: { name:
  'description' } })` and provides each with `ctx.instancePolicy(name,
  (request) => instanceKey | null)`; `onInstanceCreated` /
  `onInstanceReleased` follow private instances (a module with per-map
  state fills each new instance, as npc spawners do).
- The client context has `onTileClick((tile, button) => handled)` for
  modes that click on tiles (building), besides `onEntityClick`, and
  `canStep` and `holdWalking` to keep the player in place (see "Keeping a
  player in place").
- Effects: `defineModule({ mapProperties: { key:
  schema }, tileProperties: { key: schema } })` claims keys of map.json
  `properties` and of tileset tiles' `properties`; validation checks them
  and the editor's map form shows them. `fileRef()` marks a content field
  as a file next to the JSON (sounds). `contentChecks: { type: (value, game) =>
  findings }` warns (TW1080) about values that depend on another module's
  config, `game.moduleConfig(id)`. The server context adds
  `onPlayerArrive(fn)` (each `enter` a player gets: send them per-map
  state) and `followPlaced(ctx, type, spawn)` (server: one live entity per
  placed entity, in every instance). The client context adds
  `effect(layer)` (draw lists in the `world`, `light` or `screen` slot),
  `map()` and `onMapEnter` (the current map and its properties),
  `clock()` (server time in ms), `where(id)`, `tilesWith(key)` and
  `onAnyEvent` (cues on any broadcast event).

## Rules

1. Modules talk to each other only through public APIs and events. No
   reaching into another module's components directly.
2. Hard requirements go in `dependsOn`. Optional integration uses
   `optionalDependsOn` and `ctx.has('stats')` checks.
3. Every tunable number is config or content, not a constant in code.
4. Formulas (damage, XP curve) are replaceable hooks with a sensible default.
5. Every module ships tests, a README and default UI where it has any.
6. A module must work when it is the only optional module enabled, given
   its hard dependencies.
7. Persisted components have versions and migrations from day one: a
   component with `persist: true` declares `version` and, once that passes
   1, `migrate(data, fromVersion)` returning data of the current version
   (checked against `schema` on load). Saved components the server cannot
   use (module turned off, newer version) are kept unchanged and written
   back, never dropped. Register component types on
   `world.components` before players join.

## Windows

A window with a `key` also gets a button on touch screens, named by its
title without the key (`Bag (I)` becomes `Bag`); `windowButtons` in the game
config changes when. The buttons take the top of the page, and what docks
there starts below them. For a button of your own, `ctx.openPanel(id)` opens
any window by its panel ID, also another module's: `quests:log`,
`audio:settings`. It returns false when there is no such window. What the
server fills (`shops:window`, `trade:window`, `dialogue:window`,
`inventory:container`) has nothing in it when it is opened this way.

A window that opens takes the keyboard focus, the window itself and not its
first button: walking keys go on working and Enter still opens the chat. Tab
then goes to its x and its buttons. Closing it gives the focus back to the
window or button it came from, or to the game. While the player is typing, a
window takes nothing. Set `quiet: true` on one that opens by somebody else's
doing, such as an invitation: it then leaves the focus alone while the player
is in another window.

Redraw a window as you like, `replaceChildren` included. The button that had
the focus gets it again when the new content has one with the same text (numbers
aside) and the same `data-*` attributes, on it and around it. When there is
none, or not as many as before, the window has the focus. So give the buttons of
a list a `data-` attribute that says which row they belong to.

`onKey(code)` on a panel gets key presses while the window is open, before what
is bound to them; return true to keep the key. `dialogue` answers with 1 to 9
this way, and the hotbar does not see them.

A window ends above the HUD elements under it, such as the chat and the
hotbar, and what does not fit scrolls in it. So buttons at the end of a long
window can be out of view on a small page. To keep them in sight, give their
row `position: sticky; bottom: -6px` and a background, and set no height limit
or scrolling of your own around them. HUD elements and windows can have any
class of their own; the engine does not go by the class to know them.

Text grows with the game's `uiTextScale`. A window inherits the normal size
(12 px at 1), and so do its buttons and fields (13.33 px). On a touch screen a
field has at least 16 px, or Safari zooms the page in when a player taps it; keep
to that when you set the size of a field yourself. For another size use
`textSize(px)` from `@flagstone-engine/client`, in place of a length in pixels:
``el.style.fontSize = textSize(10)``. It also suits what must grow with the text, such
as the height of a bar with a number in it. In a style sheet that is
`calc(10px * var(--tw-text-scale, 1))`.

Escape closes the window that
opened last, one per press, unless the player is typing. That counts as
closing it with its x, so a window that the server opened (a shop, a trade)
must notice `isOpen` going false and tell the server, as `shops` does. HUD
elements stay. `ctx.bind('Escape', ...)` runs only when no window is open.

Enter and Space press the button or link that has the keyboard focus, and what
is bound to them does not run then. A button that has the focus only because
the player clicked it does not count: after a click on the hotbar, Enter still
opens the chat. At the next key that is the game's, such as a step, it lets
go of the focus, to its window if it is in one, so no focus ring appears on it.

## Name tags

`ctx.decorate(fn)` in a client part changes how an entity's name is drawn,
each frame. `Decoration` has `label` (another text; an empty string hides the
tag), `labelColor`, `labelOffset` (screen pixels up, or down when negative) and
`labelFrom: 'tile'` (count from the top edge of the tile, not from the figure).
Of each field the last decoration that sets it wins. Only the drawing changes:
chat, trade and saves keep the real name. Names of players who stand side by
side don't move apart by themselves; a game with fixed places can raise every
second one:

```ts
ctx.decorate((e) =>
  e.get(Seat) !== undefined && (e.position?.x ?? 0) % 2 === 1
    ? { labelOffset: ctx.mapText.names + 4 }
    : undefined,
);
```

## Less motion

Some players ask their system for less motion (`prefers-reduced-motion`), and
the page follows it at once, without a setting in the game. For them there are
no particles except those with `"essential": true` in their content, weather
stands still, lights don't flicker, looping sprites and tiles stay on their
first frame, and floating text fades where it stands. Characters walk as
always. Mark an effect as essential when it tells the player something nothing
else shows, such as the area of an attack. `ctx.reducedMotion()` in a client
part gives a game's own effects the same answer; ask it each frame, because it
can change while the page is open.

## Changing the world from a module

What a module's server part can do to the running world. All of it is
public API (`api/sim.api.md`, `api/server.api.md`), and tests hold it
(`packages/server/test/changing-the-world.test.ts`; the longer examples
here come from there). `instance` is a `MapInstance`, one running copy of a
map: handlers, listeners and systems get it, `ctx.world.instanceOf(entity)`
finds an entity's, and `ctx.world.instances.list()` has them all.

### Tiles

- `setTile(x, y, floor, layer, tile)` changes one tile in this copy of the
  map; `clearTile(x, y, floor, layer)` shows the map file's tile again. Both
  count at once for walking and sight, and players there see them. Whoever
  stands on a tile that becomes a wall is moved to the nearest free one. A
  position outside the map or an unknown layer throws.
- `tileAt(x, y, floor, layer)` reads a tile. `tileOverrides()` lists every
  changed one; it builds and sorts the list, so don't call it every tick.
- `tile` is a map-wide ID: 0 is empty, and a tileset's tiles start at
  `firstGids(ctx.world.project, instance.map.meta.tilesets)[n]` (from
  `@flagstone-engine/schema`) for the map's `n`th tileset. Changing the
  `tilesets` list of a map shifts the IDs, so keep a tileset and an index in
  records that must outlast that.
- Changed tiles are saved if the map has `persistence.tiles`. If not, they
  last until the server stops, or until a private copy closes.

**Your own record of tiles.** A game that digs up thousands of tiles can
leave `persistence.tiles` off, keep a record and set the tiles again. Shared
maps exist when `setup` runs; private copies come later. Keep one record per
32x32 chunk, not one per tile: it loads several times faster.

```ts
const setAgain = (instance: MapInstance): void => {
  const prefix = `dug:${instance.key}:`;
  for (const key of savedStore.keys(prefix)) {
    const floor = Number(key.slice(prefix.length).split(':')[0]);
    for (const { x, y } of dugIn(key)) instance.setTile(x, y, floor, 'ground', FLOOR);
  }
};
for (const instance of world.instances.list()) setAgain(instance); // shared maps are there already
ctx.onInstanceCreated(setAgain); // private copies come later

ctx.intent(DigIntent, (instance, _entity, { x, y, floor }) => {
  const key = `dug:${instance.key}:${floor}:${x >> 5},${y >> 5}`;
  savedStore.set(key, [...dugIn(key), { x, y }]);
  instance.setTile(x, y, floor, 'ground', FLOOR);
  return OK;
});
```

The admin command `instance reset` clears the tiles without telling the
module, whose record brings them back at the next start. On such a map
players can claim plots but not build (`building:place` answers `not_here`).

### Blocking a tile without changing it

An entity with a `Position` and `Blocker { movement: true, sight: false }`
and no `Sprite` closes its tile: steps onto it answer `occupied`. It is
saved on maps with `persistence.entities`. The browser does not know about
blockers, so a player who steps at one is drawn moving a little and then
put back; where that looks wrong, change the tile instead.

### Moving entities

- **To another map or tile:** `instance.requestTransfer(entity, { map, x, y,
  floor })` moves it when the tick ends, to the nearest free tile there. On
  the same map it stays in its copy; on another, that map's instance policy
  picks the copy. If it can't, `core:transferFailed` says why.
- **A walk for an entity of yours** (it needs `Position` and `Movement`):
  `instance.queueIntent({ entity, seq: 0, name: 'core:moveTo', data: { x, y,
  floor } })`, or `core:step`, `core:stop` and `core:face`. It runs in the
  next tick, guards apply, and the answer goes nowhere. Listen to
  `core:moved` and `core:moveBlocked` instead.
- **One step, with an answer:** `ctx.world.intents.handle`, from a system
  after `core:movement`. The step starts in this tick. A taken tile answers
  `occupied`, with no waiting or stepping aside.

```ts
ctx.system(
  defineSystem({
    id: 'boulders:roll',
    after: ['core:movement'],
    run: (instance) => {
      for (const entity of instance.entities.with(Boulder, Movement)) {
        if (instance.entities.get(entity, Boulder)?.rolling !== true) continue;
        if (instance.entities.get(entity, Movement)?.step !== null) continue;
        const result = ctx.world.intents.handle(instance, {
          entity,
          seq: 0,
          name: 'core:step',
          data: { dir },
        });
        if (!result.ok) instance.entities.set(entity, Boulder, { rolling: false }); // a wall, or someone in the way
      }
    },
  }),
);
```

- **Two steps onto one tile:** intents run in the order they arrive. The
  first gets the tile, the other `occupied`, as long as the entities have a
  `Blocker` for movement.
- **Stopping a walk on a tile:** in a `core:moved` listener, set `Movement`
  again with `path: []`.
- **Writing `Movement.step` yourself** skips every check. Do it only for
  your own entities, in a system after `core:movement`, when `step` is null,
  with `startTick: instance.tick` and `ticks: instance.ticksFor(mov.speedMs)`.
  Check the tile with `instance.isFree` and set `Position.facing` yourself.

### Looks

Writing `Sprite` on a player or any other entity changes how everyone sees
it. It is saved with a character, so put the old one back when a disguise
ends.

### What is saved, and when

Characters, saved entities and saved tiles are written together, at most
`server.saveIntervalMs` (10 s) after they change. After a crash the world
is as it was at the last save (`docs/deploy.md`).

| Keep it in | Written | Use it for |
|------------|---------|------------|
| A component with `persist: true` | with the next save | What belongs to a character, or to an entity on a map with `persistence.entities` |
| `ctx.savedStore` | with the next save | A record that must agree with the world: an item taken, a tile dug, rent paid |
| `ctx.store` | at once | What must survive even if the world goes back: a number never to be used again |

`ctx.saveNow(entities)` saves at the end of this tick. It takes the players
who must be in that save, and always writes every other unsaved change too,
so `ctx.saveNow([])` is enough after a change to the map or `savedStore`.
Every call is a save, so keep it for what a player must never lose or get
twice.

Saved components on map entities are restored after every module's `setup`;
read them in a system's first run, not in `setup`.

### Time

- `instance.scheduler` (`after(ms, fn)`, `every(ms, fn)`) and tick counts
  start again when the server does. For a timer that goes on, save the time
  left and count it down. Time while the server is off does not count.

```ts
const saved = savedStore.get('left');
let left = typeof saved === 'number' ? saved : 10_000;
const everyMs = 1000;
ctx.system(
  defineSystem({
    id: 'bell:count',
    every: world.ticksFor(everyMs),
    run: (instance) => {
      if (instance.mapId !== world.config.startMap || instance.instanceKey !== 'shared' || left <= 0) return;
      left -= everyMs;
      savedStore.set('left', left);
      if (left <= 0) ring();
    },
  }),
);
```

A system runs once per running copy of a map, hence the check for one of
them.

- **Weather:** on a map whose `weather` property is one fixed kind,
  `weather.set(id, map)` holds until the server restarts. Keep the choice in
  `savedStore` and set it again in a system's first run.

### Private copies of a map

A module with an instance policy of its own closes a copy with
`ctx.world.instances.release(mapId, instanceKey)`. It answers false for a
shared map and while a player is inside. Asked from a system, the copy
closes at the start of the next tick. A map with `persistence` is saved
first and comes back with the same key. A `ctx.onInstanceCreated` listener
runs after that saved state is in place, so before it fills a copy it can
check whether its things are there already.

### Refusing what players do

- `ctx.guard(PlaceIntent, (instance, entity, data) => code)` refuses one
  intent by its data, before anything is paid or moved. Guards see what
  players send, not what modules call.
- `ctx.use('building').addRule(rule)` refuses a build for modules too, and
  `mayBuild(entity, at)` answers for a tile (`modules/building`).
- A skill's `requires` script refuses it before the cost, for players, NPCs
  and modules (`modules/skills`).
- To keep an item in the bag, guard every way out of it that the game has:
  `DropIntent` and, with containers, `StoreIntent` in both `from` and `to`
  (`modules/inventory` has the code), and what `shops` and `trade` offer.

### Keeping a player in place

A guard decides, but the browser draws a step before the server answers. A
step that only the guard refuses is drawn and taken back, again and again
while a key is held. So the module's browser part says it too:

```ts
// On a rope: no step that ends more than 5 tiles from the post.
ctx.canStep((_from, to) => Math.max(Math.abs(to.x - post.x), Math.abs(to.y - post.y)) <= 5);

// Seated until the player stands up.
const standUp = ctx.holdWalking({ resume: 'press' });
```

- `canStep` is asked before each step from a key, and for the first step of
  a ground click. If any rule says false, nothing is sent or drawn. A held
  key walks on as soon as the rules allow it.
- `holdWalking` stops walking keys and ground clicks until its function is
  called. Clicks on entities and windows still work. With `resume: 'walk'`
  (the default) a key that is still down walks on afterwards; with `'press'`
  it must be pressed again.
- Neither ends a path that is being walked, so a walk that the server
  started goes on. `ctx.send(StopIntent, {})` ends it.
- What a module sends itself (`MoveToIntent`) is not asked about.
- Keep the guard on the server: a browser can be changed.

`skills` (statuses that prevent `move`) and `combat` (the dead) do this
already.

### Items and plots

- `inventory.containers` makes entities of your own hold items (`addKind`)
  and reads, fills and empties any container. Destroying an entity destroys
  what is in it: call `containers.empty` first, in the same tick.
- `building` frees, hands over and shares plots while their owners are away
  (`freePlot`, `givePlot`, `allowOnPlot`); `setContainerRule` decides who
  opens a built chest. `ctx.character(idOrName)` finds a character who is
  offline.
- When a game changes a tile that a player built, that build stops
  counting (`modules/building`, "Tiles that the game changes").

### Trying it with a slow connection

`flagstone dev --lag-ms 200` adds 200 ms of round trip for everyone, and
`/ws?lag=200` for one connection, on a dev server only.

## Module catalogue

"Deps" are hard dependencies; "opt" are optional integrations.

### Core gameplay

**stats** - deps: none.
Attributes (configurable list), derived stats, resources (health, mana, any
others) with regeneration, levels and XP with a replaceable curve, modifiers
with sources and durations (used later by equipment and status effects).

**inventory** - opt: stats.
Item content type (stackable, weight optional, tags, equip slot, stat
modifiers, use script). Bags, equipment slots (configurable), ground items
with ownership window and decay, loot tables, currency as an item or a
counter (config). Containers: entities that hold items, saved with the map.
UI: bag, container and equipment panels with drag and drop, ground
item tooltips.

**combat** - deps: stats.
Target selection, auto-attack on a per-attacker swing timer, melee and
ranged basic attacks (range + line of sight), damage formula hook, threat
table per NPC, death, respawn of players (at the config's place, or where a
`respawnAt` rule says),
combat state (in/out of combat). UI: target frame, health bars, floating
damage numbers.

**npc** - opt: stats, combat, inventory. (`rewards(rule)` lets parties share kill XP and loot.)
NPC content type (sprite, stats, behaviour, loot table, faction). Spawners
(count, area, respawn time). Behaviours as small composable states: idle,
wander, patrol, aggro in radius, chase with leash, flee at low health,
return home. Factions and hostility table. Behaviour can be extended by
script.

**chat** - deps: none. (Parties and guilds add their channels to it.)
Channels: local (range), global, whisper; other modules register channels.
Slash commands registry (shared with admin commands). Mute, flood limits,
message length limits. Hook for a word filter. UI: chat window with tabs.

### RPG systems

**flags** - deps: none.
Saved per-character flags and counters (numbers) for scripts, dialogue
conditions and quests.

**skills** - deps: stats, combat. opt: npc.
Skill content type: cost, cooldown, cast time, range, targeting (self,
entity, tile, direction), shape (single, line, cone, circle), effects
(damage, heal, apply status, teleport, summon, script). Projectiles as
transient entities that travel tile to tile on ticks. An optional
`requires` script refuses a skill before it costs anything. Status effects
(duration, stacking rule, periodic effect, modifiers). Learned skills,
hotbar. UI: hotbar, cast bar, status icons.

**dialogue** - deps: none. opt: npc, flags, quests, inventory, stats, shops.
Dialogue graphs as data: nodes, choices, conditions and actions (both
script-extensible). Players talk to NPCs a dialogue names (click or `E`).
UI: dialogue window.

**quests** - opt: inventory, npc, flags, stats (dialogue starts and turns in quests).
Quest content type: stages, objectives (kill, collect, talk, reach, custom
script), prerequisites, rewards. Per-character quest log. UI: log and
tracker.

**shops** - deps: inventory. (Dialogue opens shops with its `openShop` action.)
Shop content type (stock, prices, buy-back). UI: shop window.

**trade** - deps: inventory. opt: combat (dying cancels).
Player-to-player trade with two-step confirmation; atomic swap.

**parties** - opt: chat, stats, npc (kill rewards through npc's `rewards` hook).
Invite/leave/kick, leader, shared XP and loot rules (config), party chat
channel, member frames.

**guilds** - opt: chat.
Persistent groups with ranks and permissions, guild chat, roster.

**pvp** - deps: combat. opt: parties, guilds, inventory. Map entity type `pvp_zone`.
Rules for when players may damage players: per-map or per-zone setting
(off, on, consensual duel, guild/party protection), penalties (config).

**kit-rpg** - a preset: `kitRpg(overrides?)` returns stats, flags, inventory, combat, npc, chat, quests, shops, dialogue, skills, trade, parties, guilds, pvp, instances and building with default configs; an override replaces a config, `false` leaves a module out.

### Instances and building

**instances** - opt: parties, chat. Instance policies `perParty` (a
party's own copy; a player without a party gets their own) and `perPlayer`
for maps that name them in `instancePolicy`. Empty private instances are
released after `emptyLifetimeMs`; `maxInstances` per map. A character back
after a logout rejoins their instance while it runs, else gets a fresh one
at the same place. Admin commands `instances:list`, `instances:close`.

**building** - deps: inventory. Content type `buildables` (a tile or an
object, with an item cost); `building:place` / `remove` on maps with
`persistence.tiles` (objects also `persistence.entities`); placed entity
type `building_plot`, an area one player claims and allows others on
(`requirePlot` for housing-only games). Server calls read, free and hand
over plots, also of offline players, and rules refuse builds.
A buildable with `container: { slots }` holds items for whoever may build on
its plot. UI: build window (key U) with a ghost preview.

### Client-side effects

All four draw through the effect-layer hook and own map or
tile properties; each works alone.

**lighting** - no deps. A day/night cycle every client computes from
server time (`dayLengthMs`, `startTime`, a palette); map property
`lighting` (`outdoor`, `none`, `{ambient}`); lights on placed `light`
entities, tiles with property `light` and entities (`setLight`);
`lighting:time [HH:MM]`.

**particles** - no deps. Content type `particles` (rate, burst, life,
speed, direction, gravity, size, colours, blend, sprite frames, cues on
broadcast events); steady emitters on placed `emitter` entities, tiles
with property `particles` and entities (`attach`); `burst` from the
server. Stateless: a particle is a function of its seed and the time.

**weather** - optional: audio. Content type `weather` (rain or snow, fog,
ambient tint, a looping sound); map property `weather` (fixed, or weighted
kinds rolled with `world.rng` every `changeEveryMs`, per instance);
`weather:set`. Drawn over the view, faded on change, hidden under a roof.

**audio** - no deps. Content type `sounds` (files next to the JSON,
volume, pitch spread, positional range, channel, cues on events); map
property `music` with cross-fade; `play` from the server; a Sound window
(key O) with volumes kept in the browser.

## Third-party and game-local modules

Game-local modules live in the game's `modules/` folder and use exactly the
same API. Third-party modules are npm packages. Both are trusted code.
`flagstone module new <id>` scaffolds one with tests and README.
