# lighting

Darkness and light (decision 0047): an ambient colour per map, a day/night
cycle that every client computes from server time, and light sources on
placed entities, tiles and entities. A client-side effect: the server only
keeps the clock and the light components. No dependencies.

```ts
import { lighting } from '@flagstone-engine/lighting';

modules: [[lighting, { dayLengthMs: 20 * 60_000, startTime: '18:00' }]]
```

Definitions come from `@flagstone-engine/lighting/shared`.

## Config

| Field | Default | Meaning |
|-------|---------|---------|
| `dayLengthMs` | 1440000 (24 min) | Real milliseconds one game day lasts. |
| `startTime` | `08:00` | Time of day when the world first starts. |
| `palette` | night blue, dawn, day white, dusk | `[{ at: 'HH:MM', ambient: '#rrggbb' }]`; colours blend between points. White is full daylight. |
| `defaultMap` | `outdoor` | Lighting of maps without a `lighting` property: `outdoor` or `none`. |

The time of day is the start time plus server time plus an offset. The
module saves the time every 10 seconds, so a restart continues the day.

## Maps

Map property `lighting` (map settings in the editor, or `map.json`):

- `"outdoor"`: follows the day (default, see `defaultMap`).
- `"none"`: always bright.
- `{ "ambient": "#101018" }`: a fixed ambient, e.g. a cave.

## Light sources

All take `{ radius = 4, color = '#ffd9a0', intensity = 1, flicker = 0 }`
(radius in tiles; `flicker` 0..1 makes it waver like a torch).

- Placed entity type `light` (`flagstone map place town light 5 4
  --props '{"radius":5}'`): an invisible entity with the light in every
  instance of the map.
- Tile property `light` in a tileset: every such tile gives light
  (`"tiles": { "12": { "properties": { "light": { "radius": 3 } } } }`).
- `ctx.use('lighting').setLight(entity, light | null)`: a light that moves
  with an entity (a lantern).

Lights draw only where it is dark, and only on floors that are drawn.

## API

Server (`ctx.use('lighting')`):

```ts
interface LightingApi {
  fraction(): number;                    // time of day, 0 (midnight) .. 1
  time(): string;                        // 'HH:MM'
  setTime(text: string): boolean;        // for everyone
  setLight(entity, light | null): boolean;
}
```

Browser (`ctx.use('lighting')` in a client module): `fraction()`,
`time()`, `ambient()` (the current map's ambient colour).

## Components and events

- `lighting:light` `{ radius, color, intensity, flicker }`: sent to everyone
  who sees the entity.
- `lighting:time` `{ offsetMs }`: sent to a player on entering and to all
  when the time is set.

## Admin commands

- `lighting:time [HH:MM]` (admin): shows or sets the time of day.
