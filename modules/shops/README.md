# shops

NPC shops: stock with prices, limited items that restock over time,
selling from the bag, buy-back of what you sold, and a shop window.
Depends on inventory.

```ts
import { shops } from '@flagstone-engine/shops';

modules: [[inventory, {}], [shops, {}]]
```

Definitions come from `@flagstone-engine/shops/shared`.

## Content: `content/shops/<name>.json`

```json
{
  "name": "Bram's Goods",
  "stock": [
    { "item": "mygame:potion", "price": 8 },
    { "item": "mygame:short_sword", "count": 1, "restockMs": 60000 }
  ],
  "buys": { "tags": ["weapon"], "items": ["mygame:rat_tail"] },
  "markup": 1,
  "sellRate": 0.5
}
```

| Field | Default | Meaning |
|-------|---------|---------|
| `stock[].price` | item `value` x `markup` | Price of one. |
| `stock[].count` | unlimited | Limited stock, shared by every buyer. Resets when the server restarts. |
| `stock[].restockMs` | never | One more comes back every this many ms, up to `count`. |
| `buys` | `all` | `all`, `none`, or `{ items, tags }`: an item matches either list. |
| `sellRate` | 0.5 | The shop pays the item's `value` x this, rounded down. Items worth 0 and the currency item are never bought. |

## Opening a shop

- From a dialogue (dialogue module): the action `{ "openShop": "mygame:general" }`
  ends the conversation and opens the shop with the speaker as shopkeeper.
- From a script or module: `ctx.use('shops').open(player, 'mygame:general', keeper?)`.
- From the console: `shops:open <player> <shop>`.

With a shopkeeper the player must be within `range` tiles to open it, and
the shop closes when they walk more than `range + 1` away.

## Config

| Field | Default | Meaning |
|-------|---------|---------|
| `range` | 2 | Tiles (any direction) from the shopkeeper. |
| `buyBackSlots` | 6 | Sold items a player can buy back at the price they got, newest first. Kept until logout. |

## Intents

`shops:buy {index, count}`, `shops:sell {slot, count}` (a bag slot),
`shops:buyBack {index}`, `shops:close {}`. Refusal codes: `no_shop_open`,
`no_such_item`, `sold_out`, `too_poor`, `bag_full` (nothing changes),
`empty_slot`, `not_bought_here`, `too_far`, `unknown_shop`.

A purchase is all or nothing: if the items do not fit, the bag and the
currency are left as they were.

## API (`ctx.use('shops')`)

```ts
interface ShopsApi {
  shop(id): Shop | undefined;
  open(player, shop, keeper?): Result;
  close(player): void;
  buy(player, index, count?): Result;
  sell(player, slot, count?): Result;
  buyBack(player, index): Result;
  current(player): OpenShopValue | undefined;   // what the window shows
  price(shop, index): number | undefined;
  offer(shop, item): number | undefined;          // what it pays for one
  left(shop, index): number | null | undefined;   // null: unlimited
}
```

Events (server only): `shops:opened`, `shops:bought`, `shops:sold`
(`{player, shop, item, count, total}`).

## Client

A shop window opens with the shop: stock with prices and what is left,
the bag items the shop buys with its offer, and the buy-back list. A list
without entries has no heading. "Buy" and "Sell" move one item, "Sell all" a
whole stack, and "Buy 10" ten of an item that stacks (fewer when a stack
holds fewer or fewer are left). The
browser API `ctx.use('shops')` has `current()`, `buy(index, count?)` and
`sell(slot, count?)`.

## Commands

`shops:open <player> <shop>` (admin), `shops:stock <shop>` (moderator).
