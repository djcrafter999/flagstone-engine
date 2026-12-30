# particles

Particle emitters: smoke from a chimney, sparks on a hit,
a glow on a spell. A client-side effect: a particle's whole life is a
function of its emitter's seed and the time, so there is no per-particle
state, every client shows the same steady emitters, and golden images are
exact. No dependencies.

```ts
import { particles } from '@flagstone-engine/particles';

modules: [[particles, { maxParticles: 2000 }]]
```

Definitions come from `@flagstone-engine/particles/shared`.

## Config

| Field | Default | Meaning |
|-------|---------|---------|
| `maxParticles` | 2000 | Most particles drawn in one frame; more are skipped. |

## Content: `content/particles/<name>.json`

| Field | Default | Meaning |
|-------|---------|---------|
| `rate` | 10 | Particles per second of a steady emitter. |
| `burst` | 16 | Particles in one burst. |
| `lifetimeMs`, `lifetimeSpread` | 1000, 0.3 | Life, and how much it varies (fraction). |
| `speed`, `speedSpread` | 1, 0.5 | Tiles per second, and its variation. |
| `direction`, `spread` | 0, 360 | Degrees (0 up, 90 right); the cone around it. |
| `gravity` | 0 | Tiles/s², downwards; negative rises. |
| `size` | `[0.15, 0.05]` | Tiles at birth and death. |
| `colors` | `['#ffffff']` | Colours over the life, blended. |
| `alpha` | `[1, 0]` | Opacity at birth and death. |
| `blend` | `normal` | `add` makes fire and glows. |
| `soft` | false | A soft round glow instead of a square. |
| `sprite` | none | `{ id, frames }`: draw sprite frames over the life (`size` scales them). |
| `offset`, `area` | `{x:0,y:0}`, `{w:0,h:0}` | Start point from the tile centre, and an area around it (tiles). |
| `essential` | false | Also drawn for players who ask their system for less motion; the others are left out for them. |
| `on` | `[]` | Cues: `{ event, at = 'entity', when? }` bursts on a broadcast event. |

A cue's `at` names the event field holding an entity ID or a tile
(`{x, y, floor}`); `"."` takes `x`, `y`, `floor` from the event itself.
`when` plays it only if those fields have those values:

```json
{ "rate": 0, "burst": 12, "colors": ["#ffee88", "#ff5522"], "blend": "add",
  "on": [{ "event": "combat:hit", "at": "target" },
         { "event": "skills:castStarted", "at": "caster", "when": { "skill": "starter:firebolt" } }] }
```

## Steady emitters

- Placed entity type `emitter` `{ particles }`: in every instance of the map.
- Tile property `particles` (an ID) in a tileset: on every such tile.
- `ctx.use('particles').attach(entity, id)` / `detach`: moves with the entity.

## API

Server (`ctx.use('particles')`): `attach(entity, id)`, `detach(entity, id)`,
`burst(id, entity | { x, y, floor, map, instance? })` (sends the burst to the
players in that instance).

Browser: `burst(id, entity | { x, y, floor })`, `count()` (particles drawn
last frame).

## Components and events

- `particles:emitters` `{ ids }`: steady emitters on an entity, sent to
  everyone who sees it.
- `particles:burst` `{ id, at }`: a burst from the server.
