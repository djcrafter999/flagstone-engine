# pvp

When players may hurt players: a mode per map, zones that override it,
consensual duels, party and guild protection, and a currency penalty
for PvP deaths (decision 0042). Depends on combat; optional parties,
guilds (protection) and inventory (penalty).

```ts
import { pvp } from '@flagstone-engine/pvp';

modules: [..., [combat, {}], [pvp, { mode: 'duel', maps: { 'mygame:arena': 'on' } }]]
```

Definitions come from `@flagstone-engine/pvp/shared`.

## Modes

| Mode | Players may hurt each other |
|------|-----------------------------|
| `off` | never (not even in a duel) |
| `duel` | only in a duel they both accepted |
| `on` | always, except party / guild members when protected (duels still work) |

Where two players stand can differ: the stricter mode of the two
decides.

## Zones: `pvp_zone` map entities

```json
{ "id": "town_safe", "type": "pvp_zone", "x": 4, "y": 4,
  "props": { "mode": "off", "width": 20, "height": 12 } }
```

The rectangle starts at the entity's tile and covers every floor. With
overlapping zones the last one in the file wins.

## Config

| Field | Default | Meaning |
|-------|---------|---------|
| `mode` | `duel` | Mode outside zones on maps not in `maps`. |
| `maps` | `{}` | Mode per map ID. |
| `protectParty` / `protectGuild` | true | Members never hurt each other outside duels. |
| `dropCurrency` | 0 | Share of currency a player killed by a player (not in a duel) drops, owned by the killer. |
| `duel.range` | 5 | Tiles to challenge from; the duel ends beyond twice this. |
| `duel.requestMs` | 30000 | How long a challenge waits. |
| `duel.maxMs` | 180000 | A duel ends after this long. |

## Intents

`pvp:challenge {entity}` (challenging someone who challenged you
accepts), `pvp:answer {entity, accept}`, `pvp:yield {}`. Refusal codes:
`not_a_player`, `busy`, `no_pvp_here`, `too_far`, `no_challenge`,
`not_dueling`.

## API (`ctx.use('pvp')`)

```ts
interface PvpApi {
  modeAt(entity): 'off' | 'duel' | 'on';
  allowed(attacker, target): boolean;
  duelOf(player): EntityId | undefined;
  challenge(from, to); answer(player, from, accept); yieldDuel(player);
}
```

Events: `pvp:duelStarted`, `pvp:duelEnded` (`{a, b, winner, reason}`:
death, yield, distance, time, left) reach clients; `pvp:playerKilled`
(`{killer, victim, dropped}`) is server-side; `pvp:challenged` goes to
the challenged player's client.

## Client

The HUD (top right) shows Safe zone / Duels only / PvP zone, or the
duel with a Yield button. `B` challenges the nearest player; challenges
show Fight / Decline. The component `pvp:status {mode, duel}` is visible
to everyone.

## Commands

`pvp:mode <player>` (moderator).
