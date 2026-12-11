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
  serverOnlyContent: ['loot_tables'], // never sent to browsers (decision 0053)
  entityTypes: { },
  intents: { move: MoveIntent, drop: DropIntent, pickUp: PickUpIntent, use: UseIntent },
  events: { itemAdded: ..., itemRemoved: ..., itemUsed: ... },
});
```

- `server.ts` exports `inventory = defineServer(inventoryModule, (ctx) => {...})`
  (from `@flagstone-engine/server`) which registers systems and handlers and
  returns the module's **public API** (e.g. `give(entity, itemId, count)`),
  reachable by other modules and scripts as `ctx.use('inventory')`
  (decision 0027).
- `client.ts` does the same for the browser with `defineClient` from
  `@flagstone-engine/client`.
- Bundling takes `shared` + `client` for browsers and `shared` + `server`
  for Node: the package exports the same name from both, chosen by the
  `browser` export condition, so the config imports a module once.
- The package also exports `./shared`, `./server` and `./client`. Other
  modules and scripts import definitions and API types from
  `@flagstone-engine/<module>/shared` (`import type { StatsApi } from
  '@flagstone-engine/stats/shared'`), which also brings the typed
  `ctx.use('<module>')` into scope. Entry files do not re-export `shared`.
- Besides registration, the server context offers `content(type)`,
  `placed(entityType)`, `runScript`, `players()`, `findPlayer(name)`,
  `notify(event, data, to)` (send an event to some players now),
  `guard(check)` (refuse any intent, e.g. while dead), `onPlayerEnter` /
  `onPlayerLeave`, `store` and `log` (decisions 0027, 0031). Entities a
  module spawns that must not be saved with the map get the core
  `Unsaved` component (NPCs; spawners make them again).
- Live world (M8, decision 0046): `placed(type)` is a live list, and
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
  modes that click on tiles (building), besides `onEntityClick`.
- Effects (M9, decision 0047): `defineModule({ mapProperties: { key:
  schema }, tileProperties: { key: schema } })` claims keys of map.json
  `properties` and of tileset tiles' `properties`; validation checks them
  and the editor's map form shows them. `fileRef()` marks a content field
  as a file next to the JSON (sounds). The server context adds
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

## Module catalogue

Order reflects the roadmap. "Deps" are hard dependencies; "opt" are optional
integrations.

### M4 (first playable)

**stats** - deps: none.
Attributes (configurable list), derived stats, resources (health, mana, any
others) with regeneration, levels and XP with a replaceable curve, modifiers
with sources and durations (used later by equipment and status effects).

**inventory** - opt: stats.
Item content type (stackable, weight optional, tags, equip slot, stat
modifiers, use script). Bags, equipment slots (configurable), ground items
with ownership window and decay, loot tables, currency as an item or a
counter (config). UI: bag and equipment panels with drag and drop, ground
item tooltips.

**combat** - deps: stats.
Target selection, auto-attack on a per-attacker swing timer, melee and
ranged basic attacks (range + line of sight), damage formula hook, threat
table per NPC, death, respawn rules for players (at spawn point, config),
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

### M6 (RPG kit)

**flags** - deps: none.
Saved per-character flags and counters (numbers) for scripts, dialogue
conditions and quests (decision 0037).

**skills** - deps: stats, combat. opt: npc.
Skill content type: cost, cooldown, cast time, range, targeting (self,
entity, tile, direction), shape (single, line, cone, circle), effects
(damage, heal, apply status, teleport, summon, script). Projectiles as
transient entities that travel tile to tile on ticks. Status effects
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

### M8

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
(`requirePlot` for housing-only games). UI: build window (key U) with a
ghost preview.

### M9 (client-side effect modules)

Decision 0047. All four draw through the effect-layer hook and own map or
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
