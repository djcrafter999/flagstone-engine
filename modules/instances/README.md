# instances

Private copies of maps: one per party or one per player, for dungeons,
housing and story scenes. A map picks a policy in its `map.json`; the
module creates instances as players arrive and releases them when they
have been empty for a while. Optional dependencies: parties (for
`perParty`), chat (to tell a player there is no room).

```ts
import { instances } from '@flagstone-engine/instances';

modules: [[parties, {}], [instances, { emptyLifetimeMs: 300_000 }]]
```

`kitRpg()` includes it. Definitions come from `@flagstone-engine/instances/shared`.

## Policies

Set `instancePolicy` in a map's `map.json` (or the editor's map settings):

| Policy | Who shares an instance |
|--------|------------------------|
| `shared` (core) | Everyone: the one shared instance. |
| `perParty` | A party: members who take a portal to the map meet in their party's instance. A player without a party gets their own. |
| `perPlayer` | Nobody: one instance per character. |

- A portal to the map, an admin `teleport` to it and a login on it ask
  the policy. A portal within the map keeps you in your instance.
- Logging back in while your instance still runs puts you back in it;
  after it was released you get a fresh one at the same place.
- Instance keys: `party-<n>` (never reused, also across restarts) and
  `player-<character id>`. A `perPlayer` map with `persistence` saves each
  player's instance when it is released and restores it when they come
  back (a house that keeps its furniture).
- Every instance has its own NPCs: `npc_spawner`s fill each new instance.
- Without this module a map naming `perParty` or `perPlayer` runs shared
  (warning TW1075); a misspelt policy name is an error.

## Config

| Field | Default | Meaning |
|-------|---------|---------|
| `emptyLifetimeMs` | 300000 | How long a private instance stays after its last player leaves; then it is released. |
| `maxInstances` | 100 | Most private instances of one map at once; past it, portals to the map fail ("no room"). |

## API (`ctx.use('instances')`)

```ts
interface InstancesApi {
  list(): PrivateInstance[];                 // map, instance, owner, players, emptyTicks, closing
  ownerOf(instance): string | undefined;     // 'party:3', 'player:char:7'
  close(instance): boolean;                  // players to the start, then released
}
```

## Admin commands

- `instances:list [map]` (moderator): running private instances with
  owner, players and how long they have been empty.
- `instances:close <map> <instance>` (admin): sends the players to the
  start position and releases the instance.

The core `instance reset <map> [instance]` forgets an instance's saved state.

## Events

- `instances:opened {map, instance, owner}`: emitted in a new private instance.
- `instances:closed {map, instance, owner}`: emitted in it just before it is released.

## Engine hooks it uses

Modules can add their own policies the same way: declare them in
`defineModule({ instancePolicies: { name: 'description' } })` and provide
them with `ctx.instancePolicy(name, (request) => key | null)`.
`ctx.onInstanceCreated` / `ctx.onInstanceReleased` follow instances.
