# npc

Non-player characters from content files: spawners that place and replace
them, small combinable behaviours (wander, patrol, aggro, fight back,
leash, flee), factions, and script hooks. Optional dependencies: **stats**
(levels and health), **combat** (fighting) and **inventory** (loot). Alone,
NPCs only walk around.

```ts
import { npc } from '@flagstone-engine/npc';

modules: [[stats, {}], [inventory, {}], [combat, {}], [npc, { thinkMs: 500 }]]
```

Definitions come from `@flagstone-engine/npc/shared`.

## Content

`content/npcs/<name>.json`:

```json
{
  "name": "Rat",
  "sprite": "rat",
  "speedMs": 400,
  "faction": "monsters",
  "level": 1,
  "bonus": { "health": -30 },
  "xp": 20,
  "loot": "rat",
  "behaviour": { "aggroRadius": 3, "wander": 3, "leash": 8 },
  "onDeath": "quests:rat_killed"
}
```

| Field | Default | Meaning |
|-------|---------|---------|
| `name`, `sprite` | required | Shown name; sprite content ID. |
| `speedMs` | 400 | Time to walk one tile. |
| `faction` | `monsters` | See factions below. |
| `attackable` | true | Whether players may attack it. |
| `level`, `attributes`, `bonus` | 1 | Passed to `stats.init` (with stats). `bonus` raises resource maxima (`health`) only; for a stronger attack set `attributes` or `level`. `flagstone validate` warns (TW1080) about names that stats does not know. |
| `xp` | 0 | XP for every player who damaged it, on death (with stats). |
| `attack` | `{}` | `{ range?, swingMs? }` for its basic attack (with combat). |
| `loot` | none | Loot table, owned by the players who damaged it (with inventory). |
| `corpseMs` | the config's | How long it stays after its death. |
| `behaviour` | `{}` | Below. |
| `onSpawn`, `onDeath`, `onThink` | none | Script IDs: `{ npc }`, `{ npc, killer, attackers }`, `{ npc, state }`. |

`behaviour`:

| Field | Default | Meaning |
|-------|---------|---------|
| `aggroRadius` | 0 | Attacks hostile players it can see this close (0: never starts fights). |
| `fightsBack` | true | Attacks whoever hurt it most. |
| `wander` | 0 | Walks to random tiles this far from home while idle. |
| `wanderChance` | 0.2 | Chance per think to start a wander walk. |
| `patrol` | `[]` | Points walked in a loop while idle (instead of wandering). While somebody stands on a point, the tile beside it will do. |
| `leash` | 10 | Past this distance from home it drops the fight, walks home and heals. |
| `fleeAt` | 0 | Runs from its attacker below this share of health. |

NPCs stay on their map: they never walk onto a `portal` tile, and plan
their walks around portals. Stairs work as for players.

Two NPCs that meet where neither can get past, such as on a narrow bridge,
trade places. They never walk through a player.

## Spawners

Place `npc_spawner` entities in a map's `entities.json`:

```json
{ "id": "rats", "type": "npc_spawner", "x": 12, "y": 5,
  "props": { "npc": "rat", "count": 3, "radius": 2, "respawnMs": 30000 } }
```

NPCs are not saved with the map (`core:unsaved`): spawners recreate them
at boot, and replace each dead one `respawnMs` after its death (or when its
corpse is gone, if that takes longer).

`"respawn": false` keeps them dead: a chest that is opened once, a boss
that is killed once. This holds for one copy of the map while it runs. A
new private copy has its own, and a server restart brings them back, since
spawners do not save what died. To keep a boss dead for good, note its
death in your module's `ctx.store` and despawn it after a restart.

## Config

| Field | Default | Meaning |
|-------|---------|---------|
| `factions` | `{ monsters: { hostileTo: ["players"] } }` | Who attacks whom; players are `players`. Hostile NPC names show red, others green. |
| `thinkMs` | 500 | How often each NPC decides what to do (spread over ticks). |
| `corpseMs` | 3000 | How long a dead NPC stays before it is removed, unless its content says otherwise. |

## API (`ctx.use('npc')`)

`spawn(instance, npc, at, { level? })`, `npcOf(entity)`, `state(entity)` (`idle`,
`wander`, `patrol`, `chase`, `return`, `flee`, `dead`), `despawn(entity)`,
`hostile(a, b)`, `list(instance)`, `npc(id)`, `config`.

With `level` an NPC appears at that level instead of its content's, with
the health and attributes of it and no level-up event. Attributes that the
content sets by hand, `bonus` and `xp` stay as they are.

Events: `npc:spawned`, `npc:killed` (server only). Admin command:
`npc:spawn <npc> <x> <y> [floor] [map]`.
