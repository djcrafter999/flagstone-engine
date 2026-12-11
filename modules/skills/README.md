# skills

Skills and spells: costs, cooldowns, cast times, four kinds of targeting,
area shapes on the grid, projectiles that fly tile by tile, and status
effects (buffs, debuffs, damage over time, stuns). Hard dependencies:
**stats** (costs, power, modifiers) and **combat** (who may be hit,
damage, death). Optional: **npc** (summons).

```ts
import { skills } from '@flagstone-engine/skills';

modules: [[stats, {}], [combat, {}], [npc, {}], [skills, { startingSkills: ['game:firebolt'] }]]
```

Definitions come from `@flagstone-engine/skills/shared` (also the shape
functions `shapeTiles`, `circleTiles`, `lineTiles`, `coneTiles`,
`directionTo`).

## Skills: `content/skills/<name>.json`

```json
{
  "name": "Firebolt",
  "description": "Hurls a bolt of fire at your target.",
  "icon": { "sprite": "starter:items", "animation": "bolt" },
  "cost": { "mana": 8 },
  "cooldownMs": 2000,
  "castMs": 0,
  "range": 6,
  "targeting": "entity",
  "needsSight": true,
  "shape": { "type": "single" },
  "affects": "enemies",
  "projectile": { "sprite": "starter:items", "animation": "bolt", "speedMs": 70 },
  "effects": [{ "damage": 6, "scale": 0.5 }],
  "learnAtLevel": 1
}
```

| Field | Default | Meaning |
|-------|---------|---------|
| `cost` | `{}` | Resources spent when it goes off. |
| `cooldownMs` | 0 | Before it can be used again (plus the config's global cooldown for every skill). |
| `castMs` | 0 | Casting time. Moving, a `cast`-preventing status or death interrupts it. |
| `range` | 1 | Tiles (any direction) to the target. |
| `targeting` | `entity` | `self`; `entity` (the client uses the combat target); `tile`; `direction` (aimed at a tile, any distance). |
| `needsSight` | true | The target tile must be in sight (beyond one tile). |
| `shape` | single | `single`; `circle` with `radius` around the target; `line` / `cone` with `length` from the caster towards the target. |
| `affects` | `enemies` | Who per-entity effects reach: `enemies` (combat may attack them), `allies` (the rest, the caster included), `all`. |
| `projectile` | none | Flies from the caster towards the target at `speedMs` per tile. It stops at the first entity it may affect, or before a wall, or at the target tile, and its shape (single or circle) lands there. |
| `learnAtLevel` | none | Characters learn it on reaching that level. |

Shapes reach only tiles in the map, not walls, and in sight of where the
shape starts (the target for circles, the caster for lines and cones). A
circle of radius r holds the tiles with dx² + dy² <= r² + r (radius 1 is
the 3x3 square, radius 2 has 21 tiles). A cone is a quarter turn wide.

### Effects

| Effect | Per entity / once | Meaning |
|--------|-------------------|---------|
| `{ "damage": 6, "scale": 0.5, "stat": "attack" }` | per entity | 6 + 0.5 x the caster's stat, through the damage hook. |
| `{ "heal": 20, "scale": 0, "stat": "attack" }` | per entity | Health restored. |
| `{ "status": "game:poisoned", "chance": 1 }` | per entity | Applies a status. |
| `{ "removeStatus": "game:poisoned" }` | per entity | Takes one away. |
| `{ "teleport": true }` | once | Moves the caster to the target tile if it is free. |
| `{ "summon": "game:wolf", "count": 1 }` | once | Spawns NPCs there (npc module). |
| `{ "script": "game:boom" }` | once | Runs a script with `{ caster, skill, x, y, floor, targets }`. |

## Statuses: `content/statuses/<name>.json`

```json
{
  "name": "Poisoned",
  "icon": { "sprite": "starter:items", "animation": "venom" },
  "durationMs": 6000,
  "stacking": "stack",
  "maxStacks": 3,
  "modifiers": [{ "target": "attack", "add": -1 }],
  "periodic": { "everyMs": 1000, "damage": 2, "heal": 0 },
  "prevents": [],
  "persist": true
}
```

`stacking`: `refresh` (default: restart the time), `stack` (one more
stack up to `maxStacks`, and restart), `ignore`. Modifiers and periodic
amounts are per stack; periodic damage counts as the applier's.
`prevents`: `move` (walking intents are refused, paths cleared), `cast`.
Death ends every status. Players keep `persist` statuses over a restart
with their time left.

## Config

| Field | Default | Meaning |
|-------|---------|---------|
| `startingSkills` | `[]` | Skills every new character knows. |
| `hotbarSize` | 9 | Slots, on keys 1-9 then 0. |
| `globalCooldownMs` | 500 | After any skill, before another can start. |
| `powerStat` | `attack` | The stat `scale` multiplies when an effect names none. |
| `damage` | `max(1, amount - defense / 4)` | `({ caster, target, amount, skill, defense, rng }) => number`. |

## API (`ctx.use('skills')`)

```ts
interface SkillsApi {
  skill(id): Skill | undefined;
  learn(entity, skill): boolean;      // also puts it in the first free hotbar slot
  forget(entity, skill): void;
  knows(entity, skill): boolean;
  known(entity): string[];
  use(caster, skill, target, { learned = true }?): Result;  // target: { entity } | { x, y } | null
  cooldown(caster, skill): number;    // ms
  applyStatus(entity, status, source?): number;  // stacks after
  removeStatus(entity, status): void;
  statuses(entity): { id, stacks, leftMs }[];
  prevented(entity, 'move' | 'cast'): boolean;
}
```

Refusal codes: `unknown_skill`, `not_known`, `dead`, `casting`,
`prevented`, `cooldown`, `cost`, `no_target`, `bad_target`,
`out_of_range`, `no_sight`. NPCs and scripts use skills with
`use(npc, skill, target, { learned: false })`.

In a scenario test: `bot.intent('skills:use', { skill, entity })` (or
`{ skill, x, y }`, or `{ skill }`), then advance time for casts and
projectiles; `skills:landed` events list the tiles and targets.

## Components, intents and events

- `skills:known` `{ skills, hotbar }` (saved, owner), `skills:casting`
  (observers; null when not casting), `skills:statuses` (observers),
  `skills:savedStatuses` (saved).
- Intents `skills:use` `{ skill, entity?, x?, y? }`, `skills:hotbar` `{ slot, skill | null }`.
- Events `skills:castStarted`, `skills:castInterrupted` `{ reason }`,
  `skills:used`, `skills:landed` `{ tiles, targets }`,
  `skills:statusApplied`, `skills:statusEnded`, `skills:learned`.
  Skill damage also sends combat's `combat:hit`, so damage numbers show.

## UI

A hotbar (bottom right): keys 1-9 and 0, or click a slot. Entity skills
go off at the combat target; tile and direction skills show their shape
under the mouse while the key is held (red when out of range) and go off
when it comes up. Drag skills from the skill book (`K`) onto slots;
right-click empties one. A cast bar, the status icons of the player and
of the target, and a flash of the tiles an area skill hit.

## Admin commands

- `skills:show <player>` (moderator)
- `skills:learn <player> <skill>`, `skills:status <player> <status>` (admin)
