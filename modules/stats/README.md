# stats

Attributes, derived stats, resources (health, mana, any others) with
regeneration, levels and XP on a replaceable curve, and modifiers with
sources and durations. No dependencies.

```ts
import { stats } from '@flagstone-engine/stats';

export default defineGame({
  // ...
  modules: [[stats, { attributes: ['strength', 'agility', 'intellect', 'stamina'] }]],
});
```

Definitions (components, events, the API type) come from
`@flagstone-engine/stats/shared`; the package root gives the server part in Node
and the client part in browsers.

## Config

| Field | Default | Meaning |
|-------|---------|---------|
| `attributes` | `strength, agility, intellect, stamina` | Attribute names. |
| `startAttribute` | 5 | Starting value of each attribute. |
| `attributePerLevel` | 1 | Points every attribute gains per level. |
| `attributesPerLevel` | `{}` | Per-attribute overrides of the above. |
| `resources` | health, mana | `name -> { base, perLevel, from: { attr: perPoint }, regenPerSecond, regenWhenEmpty, public, color }`. `public` resources show as bars over heads. |
| `derived` | attack, defense | `name -> { base, perLevel, from }`. |
| `maxLevel` | 50 | |
| `showLevel` | true | Whether players see levels and XP (below). |
| `xpCurve` | `level => round(100 * level^1.5)` | XP needed to go from `level` to the next. |

Names of attributes, resources and derived stats must all differ, and
`from` may name only attributes (`validate` reports TW1204 otherwise).

`regenWhenEmpty` says whether a resource at 0 comes back by itself. Its own
default is `false`, which is right for health: the dead stay dead. The
default `mana` sets it to `true`. If you write your own `resources`, set it
on each one that should come back from 0 (mana, energy, stamina).

Maximum of a resource: `base + perLevel * (level - 1) + sum(attribute *
from)`, then modifiers. A derived stat works the same way. Modifiers on a
target add `add`, then multiply by `1 + mul` (summed per target).

## Components

- `stats:stats` (saved, owner): level, XP, attributes, current resources.
- `stats:vitals` (observers): level and public resource bars.
- `stats:modifiers` (owner, not saved: owners add theirs again).

## Server API: `ctx.use('stats')`

`init(entity, { level?, attributes?, bonus? })`, `has`, `level`,
`value(entity, name)` (attribute, derived stat or resource maximum),
`resource(entity, name)`, `change(entity, resource, delta)`, `set`,
`heal`, `restore`, `addXp`, `xpToNext(level)`, `addModifier(entity, {
source, target, add?, mul?, durationMs? })`, `removeModifiers(entity,
source)`, `blockRegen(fn)`. Characters get stats when they enter the
world; NPCs need `init`.

## Events

`stats:resourceChanged`, `stats:depleted` (a resource hit 0),
`stats:xpGained` and `stats:leveledUp` (both broadcast).

## Admin commands

`stats:show <player>` (moderator), `stats:xp <player> <amount>`,
`stats:set <player> <resource> <value>` (admin).

## UI

A HUD frame (top left) with level, resource bars and an XP bar; bars over
the heads of everyone with public resources; "Level N!" floating text.
Client API: `ctx.use('stats').own()` and `showLevel`.

For a game without levels, or one that keeps them to itself, set
`showLevel: false`. The HUD frame then has the resource bars only, a
level-up shows no text, and combat's target frame and the party windows
leave the level out. Characters still gain XP and levels; `maxLevel: 1`
stops that too. The numbers still reach the browser, so this is not a way
to keep them secret. A game's own windows can follow the same setting with
`ctx.use('stats').showLevel`.
