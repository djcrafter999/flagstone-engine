# combat

Click a target, auto-attack on a per-attacker swing timer: melee and
ranged basic attacks with range and line of sight, a replaceable damage
formula, a threat table per entity, death, player respawn, and in/out of
combat. Hard dependency: **stats** (health, `attack`, `defense`).

```ts
import { stats } from '@flagstone-engine/stats';
import { combat } from '@flagstone-engine/combat';

modules: [[stats, {}], [combat, { swingMs: 1500 }]]
```

Definitions come from `@flagstone-engine/combat/shared`.

## Config

| Field | Default | Meaning |
|-------|---------|---------|
| `swingMs` | 1500 | Time between basic attacks (attackers may override). |
| `range` | 1 | Reach in tiles; above 1 needs line of sight. |
| `combatMs` | 6000 | In combat this long after the last hit dealt or taken. |
| `regenInCombat` | false | Whether health regenerates in combat. |
| `damage` | `max(1, attack - defense / 2 + 0..2)` | `({ attacker, target, attack, defense, rng }) => number`. |
| `respawn` | start position, 3 s, full | `{ delayMs, map?, x?, y?, floor, restore, resources }`, below. |
| `deadMayUse` | `['chat:']` | Intent prefixes the dead may still send; others are rejected with `dead`. |

On respawn each resource goes to `restore` (0..1) times its maximum, and
to at least 1. `respawn.resources` says otherwise for one resource: its own
share, or `'keep'` to leave it as it is. Health cannot be kept.

```ts
[combat, { respawn: { restore: 0.5, resources: { hunger: 'keep', rage: 0 } } }]
```

## Where players respawn

Without a rule every player comes back at the config's place. A module or
script picks another one (a graveyard, a bed, a team's base):

```ts
ctx.use('combat').respawnAt((entity) => {
  const bed = beds.get(entity);
  return bed === undefined ? undefined : { map: 'town', x: bed.x, y: bed.y };
});
```

- Rules are asked in the order they were added, when the timer ends and
  while the player is still where they died, so `ctx.world.instanceOf(entity)`
  is the map they died on. The first place wins; `undefined` has no opinion.
- Without `map` the player stays on that map, in the same copy of it. Another
  map's instance policy picks the copy, as for a portal. `floor` is 0 by default.
- A taken tile gives the nearest free one.
- A place that cannot be used (an unknown map or floor, no free tile) is
  written to the server log, and the player goes to the config's place.
- `combat:died` tells where a player died, if a rule needs the exact tile.

## Rules

Players cannot attack players (a pvp module will add rules). `addRule((a,
t) => boolean | undefined)` adds more: any `false` forbids. Dead entities
and entities without stats cannot be attacked.

## Intents

`combat:target { entity | null }` (rejects `cannot_attack`,
`not_attackable`).

## Server API: `ctx.use('combat')`

`arm(entity, { range?, swingMs? })` (players are armed on entering),
`setTarget`, `target`, `canAttack`, `addRule`, `respawnAt`, `damage(attacker | null,
target, amount)`, `isDead`, `inCombat`, `threat(entity)` (damage per
attacker, most first), `clearThreat`.

## Components and events

`combat:target` (owner), `combat:attacker` (server only),
`combat:state { inCombat, dead }` (observers). Events (broadcast):
`combat:hit { attacker, target, damage, ranged }`, `combat:died { entity,
killer, attackers, x, y, floor }`, `combat:respawned`. NPC deaths are left
to the npc module (loot, despawn, respawn).

## UI

Click an entity with health to target it (walks into range, and follows it
while it moves away); Escape clears the target when no window is
open. A ground click or a
movement key stops the following but keeps the target, so attacks go on
once it is in range again. A target frame (top right) with name, level and health; a red
ring under the target; floating damage numbers; grey name tags on the dead.
