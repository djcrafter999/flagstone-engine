import { Died } from '@flagstone-engine/combat/shared';
import {
  Bag,
  type BagValue,
  bagOps,
  CurrencyChanged,
  type InventoryApi,
  ItemAdded,
  ItemRemoved,
} from '@flagstone-engine/inventory/shared';
import type { EntityId } from '@flagstone-engine/schema';
import { defineServer } from '@flagstone-engine/server';
import { defineSystem, type MapInstance, Name, OK, Position, reject } from '@flagstone-engine/sim';
import {
  AnswerIntent,
  CancelIntent,
  ConfirmIntent,
  type Offered,
  OfferIntent,
  ReadyIntent,
  RequestIntent,
  Tradable,
  type TradeApi,
  TradeCancelled,
  TradeCompleted,
  TradeRequested,
  type TradeResult,
  type TradeSide,
  TradeWindow,
  tradeModule,
} from './shared.ts';

interface Trade {
  readonly a: EntityId;
  readonly b: EntityId;
  readonly sides: Map<EntityId, TradeSide>;
  stage: 'offer' | 'confirm';
}

const fail = (code: string): TradeResult => ({ ok: false, code });
const emptySide = (): TradeSide => ({ items: [], currency: 0, ready: false, confirmed: false });
/** Offered stacks summed by item. */
const byItem = (items: readonly Offered[]): Map<string, number> => {
  const out = new Map<string, number>();
  for (const o of items) out.set(o.item, (out.get(o.item) ?? 0) + o.count);
  return out;
};

/** The trade module's server part (Node): list it in `modules` in flagstone.config.ts. */
export const trade = defineServer(tradeModule, (ctx): TradeApi => {
  const { config, world } = ctx;
  const inventory: InventoryApi = ctx.use('inventory');
  const currencyItem = inventory.config.currency.item;
  /** Pending requests: asked player -> asking player -> tick it expires. */
  const requests = new Map<EntityId, Map<EntityId, number>>();
  const trades = new Map<EntityId, Trade>();
  let swapping = false;

  const nameOf = (e: EntityId): string =>
    ctx.players().find((p) => p.entity === e)?.name ?? world.instanceOf(e)?.entities.get(e, Name)?.name ?? '?';
  const isPlayer = (e: EntityId): boolean => ctx.players().some((p) => p.entity === e);
  const near = (a: EntityId, b: EntityId, range: number): boolean => {
    const instance = world.instanceOf(a);
    if (instance === undefined || world.instanceOf(b) !== instance) return false;
    const p = instance.entities.get(a, Position);
    const q = instance.entities.get(b, Position);
    return (
      p !== undefined &&
      q !== undefined &&
      p.floor === q.floor &&
      Math.max(Math.abs(p.x - q.x), Math.abs(p.y - q.y)) <= range
    );
  };
  const partnerOf = (t: Trade, p: EntityId): EntityId => (t.a === p ? t.b : t.a);
  const side = (t: Trade, p: EntityId): TradeSide => t.sides.get(p) ?? emptySide();

  const show = (t: Trade): void => {
    for (const p of [t.a, t.b]) {
      const partner = partnerOf(t, p);
      world.instanceOf(p)?.entities.set(p, TradeWindow, {
        partner,
        partnerName: nameOf(partner),
        stage: t.stage,
        mine: { ...side(t, p), items: [...side(t, p).items] },
        theirs: { ...side(t, partner), items: [...side(t, partner).items] },
      });
    }
  };
  const unready = (t: Trade): void => {
    t.stage = 'offer';
    for (const [p, s] of t.sides) t.sides.set(p, { ...s, ready: false, confirmed: false });
  };
  const end = (t: Trade, reason: string | null): void => {
    for (const p of [t.a, t.b]) {
      if (trades.get(p) === t) trades.delete(p);
      const instance = world.instanceOf(p);
      if (instance?.entities.exists(p)) instance.entities.set(p, TradeWindow, null);
    }
    if (reason !== null) {
      const data = { players: [t.a, t.b], reason };
      world.instanceOf(t.a)?.events.emit(TradeCancelled, data);
      ctx.notify(TradeCancelled, data, [t.a, t.b]);
    }
  };
  const cancel = (player: EntityId, reason = 'cancelled'): void => {
    const t = trades.get(player);
    if (t !== undefined) end(t, reason);
  };

  /** Checks an offer against the bag now; returns the offered stacks or a failure code. */
  const check = (
    player: EntityId,
    items: readonly { slot: number; count: number }[],
    currency: number,
  ): Offered[] | string => {
    if (items.length > config.maxSlots) return 'too_many_items';
    const bag = world.instanceOf(player)?.entities.get(player, Bag);
    const seen = new Set<number>();
    const out: Offered[] = [];
    for (const { slot, count } of items) {
      const stack = bag?.slots[slot];
      if (seen.has(slot) || stack === null || stack === undefined || stack.count < count) return 'not_in_bag';
      seen.add(slot);
      out.push({ slot, item: stack.item, count });
    }
    if (inventory.currency(player) < currency) return 'too_poor';
    return out;
  };

  /** What a bag would hold after giving one side and getting the other; null when it cannot. */
  const simulate = (bag: BagValue, give: TradeSide, get: TradeSide): string | null => {
    let slots = bag.slots;
    let counter = bag.currency;
    const out = byItem(give.items);
    if (currencyItem !== undefined && give.currency > 0)
      out.set(currencyItem, (out.get(currencyItem) ?? 0) + give.currency);
    else counter -= give.currency;
    if (counter < 0) return 'offer_changed';
    for (const [item, count] of out) {
      const next = bagOps.take(slots, item, count);
      if (next === null) return 'offer_changed';
      slots = next;
    }
    const incoming = byItem(get.items);
    if (currencyItem !== undefined && get.currency > 0)
      incoming.set(currencyItem, (incoming.get(currencyItem) ?? 0) + get.currency);
    for (const [item, count] of incoming) {
      const def = inventory.item(item);
      if (def === undefined) return 'offer_changed';
      const r = bagOps.add(slots, item, count, def);
      if (r.left > 0) return 'bag_full';
      slots = r.slots;
    }
    return null;
  };

  /** Both confirmed: swap everything in this tick, then save both characters in one transaction. */
  const swap = (t: Trade, instance: MapInstance): TradeResult => {
    const sa = side(t, t.a);
    const sb = side(t, t.b);
    const bagA = instance.entities.get(t.a, Bag);
    const bagB = instance.entities.get(t.b, Bag);
    if (bagA === undefined || bagB === undefined) return fail('offer_changed');
    const problem = simulate(bagA, sa, sb) ?? simulate(bagB, sb, sa);
    if (problem !== null) {
      unready(t);
      show(t);
      return fail(problem);
    }
    swapping = true;
    try {
      for (const [from, s] of [
        [t.a, sa],
        [t.b, sb],
      ] as const) {
        for (const [item, count] of byItem(s.items)) inventory.take(from, item, count);
        if (s.currency > 0) inventory.addCurrency(from, -s.currency);
      }
      for (const [to, s] of [
        [t.b, sa],
        [t.a, sb],
      ] as const) {
        for (const [item, count] of byItem(s.items)) inventory.give(to, item, count);
        if (s.currency > 0) inventory.addCurrency(to, s.currency);
      }
    } finally {
      swapping = false;
    }
    end(t, null);
    const gave = [sa, sb].map((s) => ({
      items: [...byItem(s.items)].map(([item, count]) => ({ item, count })),
      currency: s.currency,
    }));
    const data = { a: t.a, b: t.b, gave };
    instance.events.emit(TradeCompleted, data);
    ctx.notify(TradeCompleted, data, [t.a, t.b]);
    if (!ctx.saveNow([t.a, t.b])) ctx.log('The trade could not be saved now; the next save writes it.');
    return OK;
  };

  const request = (from: EntityId, to: EntityId): TradeResult => {
    if (from === to || !isPlayer(to)) return fail('not_a_player');
    if (trades.has(from) || trades.has(to)) return fail('busy');
    if (!near(from, to, config.range)) return fail('too_far');
    // They already asked us: this is a yes.
    if (requests.get(from)?.has(to)) return answer(from, to, true);
    const pending = requests.get(to) ?? new Map<EntityId, number>();
    pending.set(from, world.tick + world.ticksFor(config.requestMs));
    requests.set(to, pending);
    const data = { from, name: nameOf(from), to };
    world.instanceOf(from)?.events.emit(TradeRequested, data);
    ctx.notify(TradeRequested, data, [to]);
    return OK;
  };

  const answer = (player: EntityId, from: EntityId, accept: boolean): TradeResult => {
    const pending = requests.get(player);
    const until = pending?.get(from);
    if (until === undefined || until < world.tick) return fail('no_request');
    pending?.delete(from);
    if (!accept) {
      ctx.notify(TradeCancelled, { players: [from, player], reason: 'declined' }, [from, player]);
      return OK;
    }
    if (trades.has(from) || trades.has(player)) return fail('busy');
    if (!near(from, player, config.range)) return fail('too_far');
    const t: Trade = {
      a: from,
      b: player,
      sides: new Map([
        [from, emptySide()],
        [player, emptySide()],
      ]),
      stage: 'offer',
    };
    trades.set(from, t);
    trades.set(player, t);
    show(t);
    return OK;
  };

  const offer = (
    player: EntityId,
    items: readonly { slot: number; count: number }[],
    currency: number,
  ): TradeResult => {
    const t = trades.get(player);
    if (t === undefined) return fail('not_trading');
    const checked = check(player, items, currency);
    if (typeof checked === 'string') return fail(checked);
    t.sides.set(player, { ...side(t, player), items: checked, currency });
    unready(t);
    show(t);
    return OK;
  };

  const ready = (player: EntityId): TradeResult => {
    const t = trades.get(player);
    if (t === undefined) return fail('not_trading');
    t.sides.set(player, { ...side(t, player), ready: true });
    if (side(t, t.a).ready && side(t, t.b).ready) t.stage = 'confirm';
    show(t);
    return OK;
  };

  const confirm = (player: EntityId): TradeResult => {
    const t = trades.get(player);
    const instance = world.instanceOf(player);
    if (t === undefined || instance === undefined) return fail('not_trading');
    if (t.stage !== 'confirm') return fail('not_ready');
    t.sides.set(player, { ...side(t, player), confirmed: true });
    if (side(t, t.a).confirmed && side(t, t.b).confirmed) return swap(t, instance);
    show(t);
    return OK;
  };

  const result = (r: TradeResult) => (r.ok ? OK : reject(r.code));
  ctx.intent(RequestIntent, (_i, entity, { entity: to }) => result(request(entity, to as EntityId)));
  ctx.intent(AnswerIntent, (_i, entity, { entity: from, accept }) => result(answer(entity, from as EntityId, accept)));
  ctx.intent(OfferIntent, (_i, entity, { items, currency }) => result(offer(entity, items, currency)));
  ctx.intent(ReadyIntent, (_i, entity) => result(ready(entity)));
  ctx.intent(ConfirmIntent, (_i, entity) => result(confirm(entity)));
  ctx.intent(CancelIntent, (_i, entity) => {
    if (!trades.has(entity)) return reject('not_trading');
    cancel(entity);
    return OK;
  });

  // A bag that changes during a trade (a pickup, a potion) takes back both sides' agreement.
  const changed = (entity: EntityId): void => {
    const t = trades.get(entity);
    if (swapping || t === undefined) return;
    const s = side(t, entity);
    const still = check(
      entity,
      s.items.map(({ slot, count }) => ({ slot, count })),
      s.currency,
    );
    const same =
      typeof still !== 'string' && still.every((o, i) => o.item === s.items[i]?.item && o.count === s.items[i]?.count);
    if (!same) t.sides.set(entity, { ...s, items: [], currency: 0 });
    unready(t);
    show(t);
  };
  ctx.on(ItemAdded, (_i, { entity }) => changed(entity as EntityId));
  ctx.on(ItemRemoved, (_i, { entity }) => changed(entity as EntityId));
  ctx.on(CurrencyChanged, (_i, { entity }) => changed(entity as EntityId));
  if (ctx.has('combat')) ctx.on(Died, (_i, { entity }) => cancel(entity as EntityId, 'died'));

  ctx.onPlayerEnter((instance, entity) => {
    instance.entities.set(entity, Tradable, {});
  });
  ctx.onPlayerLeave((_instance, entity) => {
    cancel(entity, 'left');
    requests.delete(entity);
    for (const pending of requests.values()) pending.delete(entity);
  });

  // Cancels trades whose players moved apart or changed maps; forgets old requests.
  ctx.system(
    defineSystem({
      id: 'trade:range',
      every: world.ticksFor(250),
      run: (instance) => {
        for (const [p, t] of trades)
          if (p === t.a && world.instanceOf(p) === instance && !near(t.a, t.b, config.range)) end(t, 'too_far');
        for (const [to, pending] of requests) {
          if (world.instanceOf(to) !== instance) continue;
          for (const [from, until] of pending) if (until < world.tick) pending.delete(from);
          if (pending.size === 0) requests.delete(to);
        }
      },
    }),
  );

  ctx.command({
    name: 'trade:show',
    role: 'moderator',
    usage: '',
    description: 'Lists the trades in progress.',
    run: () => {
      const lines = [...trades.entries()]
        .filter(([p, t]) => p === t.a)
        .map(([, t]) => {
          const say = (p: EntityId) => {
            const s = side(t, p);
            const items = s.items.map((o) => `${o.count} ${o.item}`).join(', ');
            return `${nameOf(p)} offers [${items}] and ${s.currency}${s.confirmed ? ' (confirmed)' : s.ready ? ' (ready)' : ''}`;
          };
          return `${say(t.a)}; ${say(t.b)}; stage ${t.stage}`;
        });
      return { ok: true, output: lines.length === 0 ? 'No trades in progress.' : lines.join('\n') };
    },
  });

  return {
    config,
    request,
    answer,
    offer,
    ready,
    confirm,
    cancel,
    current: (p) => (trades.has(p) ? (world.instanceOf(p)?.entities.get(p, TradeWindow) ?? undefined) : undefined),
  };
});
