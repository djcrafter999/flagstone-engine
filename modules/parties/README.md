# parties

Small groups of players: invitations, a leader, kill XP and loot shared
among members near the kill, a party chat channel and member frames.
Optional: chat (the channel), stats (frames, XP), npc (kill rewards).
Parties live in memory; logging out leaves the party.

```ts
import { parties } from '@flagstone-engine/parties';

modules: [..., [chat, {}], [parties, { loot: 'roundRobin' }]]
```

Definitions come from `@flagstone-engine/parties/shared`.

## Config

| Field | Default | Meaning |
|-------|---------|---------|
| `maxSize` | 5 | Most members. |
| `shareRange` | 12 | Members within this many tiles of a kill (same map and floor) share it. Members who damaged the NPC always do. |
| `xp` | `split` | `split`: the kill's XP divided evenly among them (at least 1 each); `full`: each gets all of it. |
| `loot` | `ffa` | `ffa`: they all own the drop; `roundRobin`: one of them at a time, in turn. |
| `inviteMs` | 60000 | How long an invitation waits. |

Kill rewards go through the npc module's `rewards(rule)` hook; players
without a party keep the npc default (all the XP, owners of the loot).

## Intents

`parties:invite {name}` (the leader, or anyone not in a party, which
makes them leader), `parties:answer {entity, accept}`, `parties:leave {}`,
`parties:kick {entity}` and `parties:promote {entity}` (leader). A party
left with one member disbands. Refusal codes: `not_a_player`,
`in_party`, `not_leader`, `party_full`, `no_invite`, `not_in_party`,
`not_a_member`.

## API (`ctx.use('parties')`)

```ts
interface PartiesApi {
  partyOf(player): number | undefined;
  members(player): EntityId[];        // leader first; just the player without a party
  leader(player): EntityId | undefined;
  together(a, b): boolean;
  invite(from, to); answer(player, from, accept); leave(player);
  kick(leader, member); promote(leader, member);
}
```

Events (server): `parties:joined`, `parties:left` (`reason`: left,
kicked, logout); `parties:invited` goes to the invited player's client.

## Client

Member frames (name, level, health; dimmed on another map; only the name
in a game without stats; no level with the stats module's `showLevel: false`) at the top left, invitations with Join / Decline at the top right, and the party
window (`P`): invite by name, leave, and for the leader Lead / Kick.
With chat, a Party tab and `/p text`, and refusals are chat lines; without
it they show in the party window, or over the player while it is closed.

## Commands

`parties:show` (moderator).
