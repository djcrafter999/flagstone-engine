# building

Players build tiles (floors, walls) and objects (chests, posts) from
items in their bag, on maps that save what is built, optionally only on
plots they claim. Depends on inventory.

```ts
import { building } from '@flagstone-engine/building';

modules: [[inventory, {}], [building, { requirePlot: true }]]
```

`kitRpg()` includes it. Definitions come from `@flagstone-engine/building/shared`.

## Where players can build

- Only on maps with `persistence.tiles: true` (objects also need
  `persistence.entities: true`) in `map.json`: what is built is saved with
  the map instance (also a private `perPlayer` instance: a house).
- On open ground only: a walkable tile with nobody on it, no map feature
  (portal, stairs, trigger) and nothing built yet; within `range` tiles,
  on the player's floor.
- Plots: a placed `building_plot` entity is an area (from its tile,
  `width` east and `height` south). A player standing in an unclaimed plot
  claims it (`building:claim`); then only they and the players they allow
  (`building:allow`) build there. With `requirePlot: true` nobody builds
  outside a plot they may build on.

## Guild plots

With the guilds module enabled, a member whose rank has the `plots`
permission (leader and officer by default) claims a plot for the guild:
`building:claim {for: 'guild'}`, or "Claim for guild" in the build
window. Its owner is then `guild:<id>`:

- Every current member builds there; joining, leaving and kicks count at
  once. Players outside the guild build there once allowed.
- Members with `plots` abandon it, allow outsiders and remove anything
  built there; other members remove what they built.
- A guild owns at most `maxGuildPlots`, apart from its members' own
  plots.
- When the guild ends (disbanded, or its last member left) its plots are
  free again; what is built stays.

```json
{ "id": "lot1", "type": "building_plot", "x": 27, "y": 28, "props": { "width": 4, "height": 3, "name": "Corner lot" } }
```

## Content: `content/buildables/`

```json
{ "name": "Wooden floor", "tile": { "tileset": "mygame:terrain", "index": 3, "layer": "ground" },
  "cost": [{ "item": "mygame:plank", "count": 1 }] }
{ "name": "Chest", "object": { "sprite": "mygame:props", "animation": "chest", "blocks": true },
  "cost": [{ "item": "mygame:plank", "count": 4 }] }
```

Give exactly one of `tile` (the map must use the tileset and have the
layer) or `object`. `icon` sets the picture in the build window.

## Containers

An `object` with `container` holds items:

```json
{ "name": "Chest", "object": { "sprite": "mygame:props", "animation": "chest" },
  "container": { "slots": 20 }, "cost": [{ "item": "mygame:plank", "count": 4 }] }
```

- Click it to walk there and open it beside the bag; drag stacks either way.
  Several players may have it open at once. The moves, events and server
  calls are inventory's (its README, Containers).
- Who may open it: whoever may build on the plot it stands on. Off plots,
  only its builder. After a handover it is the new owner's, with what is in
  it; on a plot that nobody owns it stays shut until someone claims the plot.
  Rejects: `not_your_plot`, `not_yours`, and `not_here` on a map that no
  longer saves entities.
- It cannot be taken down while it holds something (`not_empty`).
- The contents are saved with the map, together with the players' bags.
- Objects built before you added `container` become containers. Fewer
  `slots` never delete items: what is over can only be taken out. The same
  goes for removing `container`: right-click the object in the build window
  to see what is left.

A game decides differently with `setContainerRule`. It gets the usual
answer, and returns a reject code or undefined to let the player in:

```ts
building.setContainerRule((_instance, player, chest, usual) =>
  chest.buildable === 'mygame:donation_box' ? undefined : usual,
);
```

**Destroying a container.** `building:remove` protects the contents;
`instance.entities.destroy(id)` and the `instance reset` command do not:
what is inside is destroyed with the object, and no event tells of it. A
game that floods a house and wants to keep the items empties the chest first,
in the same tick, so that a crash keeps the items in one place:

```ts
const pos = instance.entities.get(id, Position);
for (const { item, count } of inventory.containers.empty(id))
  if (pos !== undefined) inventory.spawnGround(instance, pos, item, count);
instance.entities.destroy(id);
```

Items on the ground decay (`decayMs`). To keep them for longer, give them to
the owner or put them into another container.

## Tiles that the game changes

When something other than this module changes a built tile (a flood, a
script, the live editor), what was built there stops counting: no refund, no
`building:removed`, and players can build on the tile again. If the game puts
the same tile back before anyone tries to build or remove there, it counts
again, and its builder can remove it for the refund.

A built object keeps no record outside its entity. Destroying the entity ends
it, without a refund or an event, and takes what a container holds with it
(see Containers for keeping the items).

## Config

| Field | Default | Meaning |
|-------|---------|---------|
| `range` | 4 | How far (tiles) a player may build or remove. |
| `requirePlot` | false | Build only on plots one owns or is allowed on. |
| `refund` | 1 | Part of the cost given back on removal (rounded down). |
| `maxPlots` | 1 | Most plots one character may own. |
| `maxGuildPlots` | 1 | Most plots one guild may own (with guilds). |

## Intents

| Intent | Data | Rejects |
|--------|------|---------|
| `building:place` | `{buildable, x, y, floor}` | `unknown_buildable`, `not_here`, `too_far`, `blocked`, `needs_plot`, `not_your_plot`, `wrong_tileset`, `missing_items` |
| `building:remove` | `{x, y, floor}` | `too_far`, `nothing_yours` (the builder or the plot owner removes), `not_empty` (a container) |
| `building:claim` | `{for?: 'self' \| 'guild'}` | `no_plot`, `claimed`, `too_many_plots`, and for a guild `no_guild`, `not_allowed`, `too_many_guild_plots` |
| `building:abandon` | `{}` | `no_plot`, `not_your_plot` (needs `plots` on a guild plot) |
| `building:allow` | `{name, allow}` | `no_plot`, `not_your_plot` (needs `plots` on a guild plot), `not_a_player` |

## Build window (key U)

Pick a buildable; a ghost follows the mouse (green in range, red too
far). Click a tile to build, right-click to remove your own. The window
shows the plot you stand in, with Claim, Allow, Disallow and Abandon.

## API (`ctx.use('building')`)

```ts
interface BuildingApi {
  place(entity, buildable, {x, y, floor}): {ok: true} | {ok: false, code};
  remove(entity, {x, y, floor}): {ok: true} | {ok: false, code};
  claim(entity, {for?: 'self' | 'guild'}?): {ok: true} | {ok: false, code};
  abandon(entity): {ok: true} | {ok: false, code};
  plotOwner(instanceKey, plotId): string | null;   // 'char:<n>' or 'guild:<id>'
  plot(instanceKey, plotId): PlotClaim | null;     // {instance, plot, owner, ownerName, allowed}
  plots(owner?): readonly PlotClaim[];
  freePlot(instanceKey, plotId): {ok: true} | {ok: false, code};
  givePlot(instanceKey, plotId, owner): {ok: true} | {ok: false, code};
  allowOnPlot(instanceKey, plotId, character, allow): {ok: true} | {ok: false, code};
  mayBuild(entity, {x, y, floor}, buildable?): {ok: true} | {ok: false, code};
  addRule((instance, entity, {buildable, x, y, floor}) => code | undefined): void;
  setContainerRule((instance, player, container, usual) => code | undefined): void;
}
```

`place`, `remove`, `claim` and `abandon` act as the player, with every
check. `instanceKey` is `<map>#<instance>`, `town#shared` for a map that
everyone shares.

### Managing plots (rent, eviction, inheritance, sale)

`freePlot`, `givePlot` and `allowOnPlot` work whether or not the players
are online. They are trusted: they check no player, distance or plot limit
(`maxPlots`, `maxGuildPlots`), so check what your game needs first.

- Owners and characters are IDs: `char:<n>` or `guild:<id>`.
  `ctx.character(name)?.id` finds the ID of a character who is offline.
- What is built stays when a plot changes hands, and its builder may still
  remove it. The players the last owner allowed are no longer allowed.
- Rejects: `not_claimed` (`freePlot`, `allowOnPlot`), `no_plot` and
  `unknown_owner` (`givePlot`), `unknown_character` (`allowOnPlot`).

```ts
// Evict whoever has not paid; `paid` is the game's own record.
const building = ctx.use('building');
for (const claim of building.plots())
  if (!paid(claim.owner)) building.freePlot(claim.instance, claim.plot);
```

### Who may build

`mayBuild` answers for a player on the map they are on: do plots and rules
let them build on this tile? It leaves out range, free ground and cost,
which `place` checks. Without `requirePlot`, open ground outside plots is
allowed.

`addRule` lets a game refuse a build with a code of its own. Rules run
after the plot check, for players and for `building.place`, before anything
is paid. A rule cannot allow what a plot refuses.

```ts
building.addRule((_instance, _entity, { y }) => (y === 12 ? 'on_the_road' : undefined));
```

## Components, events, commands

- `building:built {owner, buildable}` on built objects (saved).
- `building:plotHere` on players (owner only): the plot they stand in.
- Events `building:placed` and `building:removed` `{entity, buildable, x, y, floor}`.
- Event `building:plotChanged` `{instance, plot, what, owner, previous, character}`:
  `what` is `claimed`, `freed` (also abandoned), `given`, `allowed` or
  `disallowed`, by a player or a server call. Read the plot's instance from
  the data: while it is not running, the event is emitted in another one. A
  guild that ends frees its plots when they are next looked at, so that
  event can come later.
- `building:plots` (moderator) lists claims; `building:unclaim <map#instance> <plot>` (admin).
