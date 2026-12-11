# trade

Player-to-player trade: both offer items and currency, both press Ready,
then both Confirm, and the swap happens in one tick and is saved for
both characters in one transaction (decision 0040). Depends on
inventory; with combat, dying cancels a trade.

```ts
import { trade } from '@flagstone-engine/trade';

modules: [[inventory, {}], [trade, {}]]
```

Definitions come from `@flagstone-engine/trade/shared`.

## Config

| Field | Default | Meaning |
|-------|---------|---------|
| `range` | 3 | Tiles (any direction) the two may be apart; farther cancels. |
| `requestMs` | 30000 | How long a request waits for an answer. |
| `maxSlots` | 12 | Most bag slots one side may offer. |

## Flow and intents

1. `trade:request {entity}`: the other player gets `trade:requested`.
2. `trade:answer {entity, accept}`: accepting opens the trade for both.
   Asking someone who already asked you counts as accepting.
3. `trade:offer {items: [{slot, count}], currency}` replaces your whole
   offer. Any offer change, and any change of either bag during the
   trade, takes back both sides' Ready and Confirm.
4. `trade:ready {}` on both sides moves the trade to the confirm stage.
5. `trade:confirm {}` on both sides swaps. If either bag cannot hold what
   it gets, nothing changes and the confirm is refused with `bag_full`.

`trade:cancel {}` ends it. Walking more than `range` apart, changing
map, leaving the game or dying also end it (`trade:cancelled` with a
reason: `cancelled`, `declined`, `too_far`, `left`, `died`).

Refusal codes: `not_a_player`, `busy`, `too_far`, `no_request`,
`not_trading`, `not_in_bag`, `too_poor`, `too_many_items`, `not_ready`,
`bag_full`, `offer_changed`.

## API (`ctx.use('trade')`)

```ts
interface TradeApi {
  request(from, to): Result;
  answer(player, from, accept): Result;
  offer(player, items, currency): Result;
  ready(player): Result;
  confirm(player): Result;
  cancel(player, reason?): void;
  current(player): TradeView | undefined;   // what the window shows
}
```

Events: `trade:requested`, `trade:completed` (`{a, b, gave}`),
`trade:cancelled` (`{players, reason}`); the server sends them to the
players' clients.

## Client

`T` asks the nearest player in range. A request shows Accept / Decline
(top right). The trade window shows both offers; drag a stack from the
bag into your side, click an offered item to take it back, type the
currency, then Ready and Confirm. Browser API: `current()`,
`request(entity)`.

## Commands

`trade:show` (moderator) lists trades in progress.
