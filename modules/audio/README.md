# audio

Sound effects and music: sounds play on events, quieter
and panned with distance from the player; each map can loop music, which
cross-fades on a map change. Volumes are set by the player in the Sound
window (key O) and kept in the browser. Web Audio; nothing plays until the
player clicks or presses a key (a browser rule). No dependencies.

```ts
import { audio } from '@flagstone-engine/audio';

modules: [[audio, { musicVolume: 0.4 }]]
```

Definitions come from `@flagstone-engine/audio/shared`.

## Config

| Field | Default | Meaning |
|-------|---------|---------|
| `volume`, `musicVolume`, `effectsVolume`, `ambientVolume` | 1, 0.5, 1, 0.7 | Starting volumes, 0..1. |
| `maxVoices` | 16 | Most sounds at once; more are skipped. |
| `crossfadeMs` | 2000 | Music fade between maps. |

## Content: `content/sounds/<name>.json`

Sound files (`.wav`, `.ogg`, `.mp3`) sit next to the JSON file;
`validate` reports a missing one (TW1078). `pnpm art:placeholder --sounds
--game <dir>` writes placeholder sounds and their JSON files.

| Field | Default | Meaning |
|-------|---------|---------|
| `file` or `files` | | One file, or several to pick from each time. |
| `volume` | 1 | 0..1. |
| `pitchSpread` | 0 | Speed varies by up to this fraction. |
| `positional` | true | Quieter with distance, panned. |
| `range` | 12 | Tiles at which it can no longer be heard. A sound at an entity the player's client does not have (out of `viewRadius`) is not heard either, whatever the range; give a tile for that. |
| `channel` | `effects` | `effects`, `music` or `ambient` (which slider). |
| `on` | `[]` | Cues `{ event, at = 'entity', when? }`, as in the particles module. |

```json
{ "file": "hit.wav", "pitchSpread": 0.1, "on": [{ "event": "combat:hit", "at": "target" }] }
```

## Maps

Map property `music`: a sound ID, or `{ "sound": "mygame:town", "volume": 0.6 }`.

## API

Server (`ctx.use('audio')`): `play(id, entity | { x, y, floor, map, instance? } | null, to?)`.
Without `to`, a sound at an entity reaches the players in its copy of the
map, and one at a point the players on that map in every copy of it. Name
the copy with `instance` (`instance.instanceKey`) to keep the sound there, as
on a `perParty` map. `null` and no `to`: everyone. It answers `false` when
the sound, entity, map or copy does not exist.

Browser: `play(id, at?)`, `loop(name, id | null)` (named loops: the weather
module's rain), `volumes()`, `setVolume(kind, value)`, `unlocked()`.
`createAudio(backend)` makes the client part with another backend (tests).

## Events

- `audio:play` `{ id, at }`: a sound from the server.
