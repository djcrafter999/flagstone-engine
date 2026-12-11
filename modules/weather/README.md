# weather

Rain, snow, fog and clouds (decision 0047). The server keeps each
instance's weather and changes it on a schedule with the world's RNG;
clients draw it over the view, fading between kinds. Weather is hidden
under a roof. Optional: `audio` (a looping sound while it lasts).

```ts
import { weather } from '@flagstone-engine/weather';

modules: [[weather, { fadeMs: 3000 }]]
```

Definitions come from `@flagstone-engine/weather/shared`.

## Config

| Field | Default | Meaning |
|-------|---------|---------|
| `fadeMs` | 3000 | How long weather fades in and out on a change. |

## Content: `content/weather/<name>.json`

```json
{
  "name": "Rain",
  "precipitation": { "kind": "rain", "density": 4, "speed": 12, "angle": 10,
                     "color": "#a8c0e0", "alpha": 0.6, "size": 0.5 },
  "fog": { "color": "#c8d0d8", "alpha": 0.35, "drift": 0.3 },
  "ambient": "#b0b8c8",
  "sound": "mygame:rain"
}
```

Every part is optional. `precipitation.kind` is `rain` (streaks `size`
tiles long) or `snow` (flakes `size` tiles wide, swaying); `density` is
drops per 100 x 100 CSS pixels; `angle` leans it (wind). `fog` is a veil
with drifting patches. `ambient` is multiplied into the light (clouds),
with or without the lighting module. `sound` loops on the ambient channel
when the audio module is enabled.

## Maps

Map property `weather`:

- `"mygame:rain"` or `"clear"`: always that.
- `{ "kinds": [{ "id": "clear", "weight": 3 }, { "id": "mygame:rain", "weight": 1 }], "changeEveryMs": 300000 }`:
  the server picks again every `changeEveryMs`.

Maps without it have no weather. Private instances each have their own.

## API

Server (`ctx.use('weather')`): `current(map, instance?)` (null: clear),
`set(id | null, map, instance?)` (until the next change).

Browser: `current()`.

## Events

- `weather:changed` `{ id, instant }`: sent to a player on arriving on a map
  (instant) and to the instance's players on each change.

## Admin commands

- `weather:set [weather|clear] [map] [instance]` (admin): shows or sets the
  weather (default: the start map's shared instance).
