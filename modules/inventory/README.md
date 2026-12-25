# inventory

Items, bags, equipment slots, ground items with an ownership window and
decay, loot tables and currency. Optional integration: **stats**
(equipment stat modifiers).

```ts
import { inventory } from '@flagstone-engine/inventory';

modules: [[inventory, { bagSlots: 20 }]]
```

Definitions (components, intents, events, schemas, the API type) come from
`@flagstone-engine/inventory/shared`.

## Config

| Field | Default | Meaning |
|-------|---------|---------|
| `bagSlots` | 20 | Slots in a character's bag. |
| `equipSlots` | head, chest, legs, feet, main_hand, off_hand | |
| `ownershipMs` | 30000 | How long only the owners of dropped loot may take it. |
| `decayMs` | 120000 | How long items stay on the ground. |
| `pickupRange` | 1 | Tiles away (any direction) an item can be picked up from. |
| `containerRange` | 1 | Tiles away (any direction, same floor) a container can be used from. |
| `currency` | `{ name: 'gold' }` | A counter; with `item` (an item ID) currency is that stackable item. `sprite` draws coins on the ground. |
| `groundSprite` | none | Sprite for ground items whose item has none. |

## Content

`content/items/<name>.json`: `name`, `description`, `sprite` (+
`animation`, default `idle`; one sheet can hold many items as named
animations), `stackable`, `maxStack`, `weight`, `tags`, `slot`,
`modifiers` (`[{ target, add, mul }]`, applied with stats while
equipped), `onUse` (script, gets `{ user, item, slot }`), `consume`
(default true with `onUse`), `value`.

`content/loot_tables/<name>.json`: `rolls` picks from `entries` (`item`,
`weight`, `min`, `max`) by weight; every `always` entry drops with its
`chance`; `currency: { min, max }`. Rolls use `world.rng`.

## Intents

`inventory:move { from, to }` (slot refs `{ bag: n }` or `{ equip: slot }`:
reorder, merge stacks, equip, unequip, swap), `inventory:drop { bag, count? }`,
`inventory:pickUp { entity }`, `inventory:use { bag }`. Rejections:
`empty_slot`, `bad_slot`, `wrong_slot`, `stack_full`, `not_usable`,
`not_found`, `too_far`, `not_yours`, `bag_full`.

## Server API: `ctx.use('inventory')`

`item(id)`, `give(entity, item, count?)` (returns what did not fit),
`take`, `count`, `slots(entity)` (the bag's slots in order),
`replace(entity, slot, item, count?)` (another item in the same slot), `currency`, `addCurrency(entity, amount)` (negative
spends; false if not enough), `equipped`, `spawnGround(instance, at, item
| null, count, owners?)`, `dropLoot(instance, at, table, owners?)`.

## Containers

Entities that hold items. The building module makes built chests containers
(`container` in a buildable); a module makes its own entities containers with
a kind:

```ts
inventory.containers.addKind({
  slots: (instance, entity) => (isVault(entity) ? 30 : undefined),
  refuse: (instance, player, entity) => (hasKey(player) ? undefined : 'locked'), // optional
});
```

In the browser, `ctx.use('inventory').openContainer(entity)` walks there and
opens it (call it from `onEntityClick`).

Intents: `inventory:openContainer { entity }`, `inventory:closeContainer {}`
and `inventory:store { entity, from, to }` with slot refs `{ bag: n }` or
`{ container: n }`: store, take, merge, swap, reorder. Rejections:
`not_a_container`, `too_far`, the kind's code, `not_open`, `empty_slot`,
`bad_slot`, `stack_full`. Equipment goes through the bag. Walking away or
losing access closes the window.

Server calls on `ctx.use('inventory').containers`, which ask no one's
permission except `open`: `slots(container)`, `put(container, item, count?)`
(returns what did not fit), `take(container, item, count?)`,
`empty(container)` (returns the stacks), `open(player, container)`,
`close(player)`, `opened(player)`.

- Contents are saved with the container's entity, in one transaction with the
  bags, on maps that persist entities. In an entity that is not saved (an
  NPC, or on a map without `persistence.entities`) they are gone after a
  restart.
- Destroying the entity destroys what is in it: call `empty` first, in the
  same tick, to keep the items.
- A guard that keeps an item out of containers looks at the bag slot in `from`
  and in `to`, because a swap stores what the bag slot held:

```ts
ctx.guard(StoreIntent, (_instance, player, { from, to }) => {
  const bag = inventory.slots(player);
  const soulbound = [from, to].some((ref) => 'bag' in ref && bag[ref.bag]?.item === 'mygame:relic');
  return soulbound ? 'soulbound' : undefined;
});
```

Events: `itemStored` and `itemTaken` `{ container, entity, item, count }`,
where `entity` is the player, or null for a server call. For a player's move
the bag's `itemRemoved` and `itemAdded` come too.

## Components and events

`inventory:bag` and `inventory:equipment` (saved, owner),
`inventory:ground` (saved with maps that persist entities, observers; time
counts down in ms so it survives restarts), `inventory:container` (saved, not
sent) and `inventory:containerWindow` (owner: the container they have open).
Events: `itemAdded`,
`itemRemoved`, `itemUsed`, `equipmentChanged`, `currencyChanged`,
`pickedUp` (broadcast).

## Admin commands

`inventory:give <player> <item> [count]` (admin), `inventory:show <player>`
(moderator).

## UI

Bag window (I) and equipment window (C) with drag and drop between slots,
double-click to use, a drop zone; currency in the bag footer. Ground items
show their name; clicking one walks there and picks it up. An open container
shows above the bag.
