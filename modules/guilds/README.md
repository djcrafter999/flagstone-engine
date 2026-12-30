# guilds

Lasting groups of characters: a name, ranks with permissions, a roster
that keeps offline members, a message of the day, and a guild chat
channel (with chat). Guilds are kept in the module's key-value store;
each character's membership is a saved component that others see.

```ts
import { guilds } from '@flagstone-engine/guilds';

modules: [..., [chat, {}], [guilds, {}]]
```

Definitions come from `@flagstone-engine/guilds/shared`.

## Config

| Field | Default | Meaning |
|-------|---------|---------|
| `ranks` | leader, officer, member | Highest first, each `{ id, name, can }`. The first is the leader's (one member); new members get the last. Permissions: `invite`, `kick`, `promote`, `motd`, `disband`, `plots` (claim and manage guild building plots; leader and officer by default). |
| `maxMembers` | 100 | Most members. |
| `nameLength` | `{ min: 3, max: 24 }` | Guild name length. Names use letters, digits, spaces, `'`, `_`, `-` and are unique (any case). |
| `inviteMs` | 60000 | How long an invitation waits. |

`kick` and `promote` work only on members ranked below you, and promote
only to ranks below yours. The leader hands over the lead by setting a
member to the first rank (the old leader takes the second). A leader who
leaves is followed by the highest-ranked member; a guild with no members
is deleted.

## Intents

`guilds:create {name}`, `guilds:invite {name}`, `guilds:answer {guild,
accept}`, `guilds:leave {}`, `guilds:kick {name}`, `guilds:setRank {name,
rank}`, `guilds:motd {text}`, `guilds:disband {}`. Refusal codes:
`bad_name`, `name_taken`, `in_guild`, `not_in_guild`, `not_allowed`,
`not_a_player`, `not_a_member`, `unknown_rank`, `guild_full`, `no_invite`.

## API (`ctx.use('guilds')`)

```ts
interface GuildsApi {
  guildOf(player): { guild, name, rank } | undefined;
  together(a, b): boolean;
  guild(id): GuildRecord | undefined;  // { id, name, motd, members: { [character]: rank } }
  list(): string[];
  create, invite, answer, leave, kick, setRank, motd, disband;
  can(player, permission): boolean;
}
```

Event `guilds:changed` (`{guild, what, member}`: created, joined, left,
kicked, rank, motd, disbanded); `guilds:invited` goes to the invited
player's client.

## Client

The guild window (`G`): create a guild, or the roster (online first by
rank) with ▲ / ▼ / Kick where your rank allows, invite, message of the
day, Leave and Disband. Invitations show at the top right. With chat, a
Guild tab and `/gu text`, and refusals are chat lines; without it they
show in the guild window, or over the player while it is closed. Browser API: `roster()`, `guildName(entity)`.

## Commands

`guilds:list`, `guilds:show <id or name>` (moderator).
