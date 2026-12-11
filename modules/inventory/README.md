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
`take`, `count`, `currency`, `addCurrency(entity, amount)` (negative
spends; false if not enough), `equipped`, `spawnGround(instance, at, item
| null, count, owners?)`, `dropLoot(instance, at, table, owners?)`.

## Components and events

`inventory:bag` and `inventory:equipment` (saved, owner),
`inventory:ground` (saved with maps that persist entities, observers; time
counts down in ms so it survives restarts). Events: `itemAdded`,
`itemRemoved`, `itemUsed`, `equipmentChanged`, `currencyChanged`,
`pickedUp` (broadcast).

## Admin commands

`inventory:give <player> <item> [count]` (admin), `inventory:show <player>`
(moderator).

## UI

Bag window (I) and equipment window (C) with drag and drop between slots,
double-click to use, a drop zone; currency in the bag footer. Ground items
show their name; clicking one walks there and picks it up.
