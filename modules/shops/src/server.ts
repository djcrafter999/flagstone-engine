import { Bag, type InventoryApi } from '@flagstone-engine/inventory/shared';
import type { EntityId } from '@flagstone-engine/schema';
import { defineServer } from '@flagstone-engine/server';
import { defineSystem, type MapInstance, OK, Position, reject } from '@flagstone-engine/sim';
import {
  BuyBackIntent,
  BuyIntent,
  CloseShopIntent,
  ItemBought,
  ItemSold,
  OpenShop,
  type OpenShopValue,
  SellIntent,
  type Shop,
  ShopOpened,
  type ShopResult,
  type ShopsApi,
  shopsModule,
} from './shared.ts';

interface Session {
  readonly shop: string;
  readonly keeper: EntityId | null;
}
interface Sold {
  readonly item: string;
  readonly count: number;
  readonly price: number;
}
/** Limited stock of one entry: `left` at tick `since` (restocking counts from there). */
interface Stock {
  left: number;
  since: number;
}

const fail = (code: string): ShopResult => ({ ok: false, code });

/** The shops module's server part (Node): list it in `modules` in flagstone.config.ts. */
export const shops = defineServer(shopsModule, (ctx): ShopsApi => {
  const { config, world } = ctx;
  const content = ctx.content('shops');
  const inventory: InventoryApi = ctx.use('inventory');
  const sessions = new Map<EntityId, Session>();
  const buyBacks = new Map<EntityId, Sold[]>();
  const stocks = new Map<string, Stock>();

  const priceOf = (shop: Shop, index: number): number | undefined => {
    const e = shop.stock[index];
    if (e === undefined) return undefined;
    return e.price ?? Math.round((inventory.item(e.item)?.value ?? 0) * shop.markup);
  };
  const offerOf = (shop: Shop, item: string): number | undefined => {
    const def = inventory.item(item);
    const { buys } = shop;
    if (def === undefined || item === inventory.config.currency.item || buys === 'none') return undefined;
    if (buys !== 'all' && !buys.items.includes(item) && !def.tags.some((t) => buys.tags.includes(t))) return undefined;
    const pay = Math.floor(def.value * shop.sellRate);
    return pay > 0 ? pay : undefined;
  };

  /** Limited stock left now, restocking lazily from ticks; null when unlimited. */
  const stockLeft = (id: string, shop: Shop, index: number): number | null => {
    const e = shop.stock[index];
    if (e?.count === undefined) return null;
    const key = `${id}#${index}#${e.item}`;
    const s = stocks.get(key) ?? { left: e.count, since: world.tick };
    s.left = Math.min(s.left, e.count);
    if (e.restockMs !== undefined && s.left < e.count) {
      const per = Math.max(1, world.ticksFor(e.restockMs));
      const back = Math.floor((world.tick - s.since) / per);
      if (back > 0) {
        s.left = Math.min(e.count, s.left + back);
        s.since = s.left === e.count ? world.tick : s.since + back * per;
      }
    }
    stocks.set(key, s);
    return s.left;
  };
  const useStock = (id: string, shop: Shop, index: number, n: number): void => {
    const e = shop.stock[index];
    const left = stockLeft(id, shop, index);
    if (e?.count === undefined || left === null) return;
    const s = stocks.get(`${id}#${index}#${e.item}`);
    if (s === undefined) return;
    if (left === e.count) s.since = world.tick; // the restock clock starts at the first sale
    s.left = left - n;
  };

  const near = (instance: MapInstance, a: EntityId, b: EntityId, range: number): boolean => {
    const p = instance.entities.get(a, Position);
    const q = instance.entities.get(b, Position);
    return (
      p !== undefined &&
      q !== undefined &&
      p.floor === q.floor &&
      Math.max(Math.abs(p.x - q.x), Math.abs(p.y - q.y)) <= range
    );
  };

  const view = (player: EntityId, s: Session, shop: Shop): OpenShopValue => {
    const instance = world.instanceOf(player);
    const bag = instance?.entities.get(player, Bag);
    const offers: Record<string, number> = {};
    for (const stack of bag?.slots ?? []) {
      if (stack === null || stack.item in offers) continue;
      const pay = offerOf(shop, stack.item);
      if (pay !== undefined) offers[stack.item] = pay;
    }
    return {
      shop: s.shop,
      name: shop.name,
      keeper: s.keeper,
      stock: shop.stock.map((e, i) => ({
        item: e.item,
        price: priceOf(shop, i) ?? 0,
        left: stockLeft(s.shop, shop, i),
      })),
      offers,
      buyBack: [...(buyBacks.get(player) ?? [])],
    };
  };
  const refresh = (player: EntityId): void => {
    const s = sessions.get(player);
    const instance = world.instanceOf(player);
    if (s === undefined || instance === undefined) return;
    const shop = content.get(s.shop);
    if (shop === undefined) {
      close(player);
      return;
    }
    const next = view(player, s, shop);
    const now = instance.entities.get(player, OpenShop);
    if (JSON.stringify(now) !== JSON.stringify(next)) instance.entities.set(player, OpenShop, next);
  };

  const close = (player: EntityId): void => {
    if (!sessions.delete(player)) return;
    world.instanceOf(player)?.entities.set(player, OpenShop, null);
  };

  const open = (player: EntityId, id: string, keeper: EntityId | null = null): ShopResult => {
    const instance = world.instanceOf(player);
    if (content.get(id) === undefined) return fail('unknown_shop');
    if (instance === undefined) return fail('no_entity');
    if (keeper !== null && !(instance.entities.exists(keeper) && near(instance, player, keeper, config.range)))
      return fail('too_far');
    close(player);
    sessions.set(player, { shop: id, keeper });
    instance.events.emit(ShopOpened, { player, shop: id, keeper });
    refresh(player);
    return OK;
  };

  /** The open shop, or a failure. */
  const session = (player: EntityId): { s: Session; shop: Shop; instance: MapInstance } | ShopResult => {
    const s = sessions.get(player);
    const shop = s === undefined ? undefined : content.get(s.shop);
    const instance = world.instanceOf(player);
    if (s === undefined || shop === undefined || instance === undefined) return fail('no_shop_open');
    return { s, shop, instance };
  };

  /** Gives items for currency, all or nothing. */
  const deliver = (player: EntityId, item: string, count: number, total: number): ShopResult => {
    if (inventory.currency(player) < total) return fail('too_poor');
    const left = inventory.give(player, item, count);
    if (left > 0) {
      inventory.take(player, item, count - left);
      return fail('bag_full');
    }
    if (!inventory.addCurrency(player, -total)) {
      inventory.take(player, item, count);
      return fail('too_poor');
    }
    return OK;
  };

  const buy = (player: EntityId, index: number, count = 1): ShopResult => {
    const at = session(player);
    if ('ok' in at) return at;
    const { s, shop, instance } = at;
    const e = shop.stock[index];
    const price = priceOf(shop, index);
    if (e === undefined || price === undefined) return fail('no_such_item');
    const left = stockLeft(s.shop, shop, index);
    if (left !== null && left < count) return fail('sold_out');
    const total = price * count;
    const r = deliver(player, e.item, count, total);
    if (!r.ok) return r;
    useStock(s.shop, shop, index, count);
    instance.events.emit(ItemBought, { player, shop: s.shop, item: e.item, count, total });
    refresh(player);
    return OK;
  };

  const sell = (player: EntityId, slot: number, count = 1): ShopResult => {
    const at = session(player);
    if ('ok' in at) return at;
    const { s, shop, instance } = at;
    const stack = instance.entities.get(player, Bag)?.slots[slot];
    if (stack === null || stack === undefined) return fail('empty_slot');
    const pay = offerOf(shop, stack.item);
    if (pay === undefined) return fail('not_bought_here');
    const n = Math.min(count, stack.count);
    const total = pay * n;
    if (!inventory.take(player, stack.item, n)) return fail('empty_slot');
    if (!inventory.addCurrency(player, total)) {
      inventory.give(player, stack.item, n);
      return fail('bag_full');
    }
    if (config.buyBackSlots > 0)
      buyBacks.set(
        player,
        [{ item: stack.item, count: n, price: total }, ...(buyBacks.get(player) ?? [])].slice(0, config.buyBackSlots),
      );
    instance.events.emit(ItemSold, { player, shop: s.shop, item: stack.item, count: n, total });
    refresh(player);
    return OK;
  };

  const buyBack = (player: EntityId, index: number): ShopResult => {
    const at = session(player);
    if ('ok' in at) return at;
    const list = buyBacks.get(player) ?? [];
    const sold = list[index];
    if (sold === undefined) return fail('no_such_item');
    const r = deliver(player, sold.item, sold.count, sold.price);
    if (!r.ok) return r;
    buyBacks.set(
      player,
      list.filter((_, i) => i !== index),
    );
    at.instance.events.emit(ItemBought, {
      player,
      shop: at.s.shop,
      item: sold.item,
      count: sold.count,
      total: sold.price,
    });
    refresh(player);
    return OK;
  };

  const intentResult = (r: ShopResult) => (r.ok ? OK : reject(r.code));
  ctx.intent(BuyIntent, (_i, entity, { index, count }) => intentResult(buy(entity, index, count)));
  ctx.intent(SellIntent, (_i, entity, { slot, count }) => intentResult(sell(entity, slot, count)));
  ctx.intent(BuyBackIntent, (_i, entity, { index }) => intentResult(buyBack(entity, index)));
  ctx.intent(CloseShopIntent, (_i, entity) => {
    if (!sessions.has(entity)) return reject('no_shop_open');
    close(entity);
    return OK;
  });

  // Closes shops whose keeper left or is too far away; keeps stock, offers and restocks current.
  ctx.system(
    defineSystem({
      id: 'shops:sessions',
      every: world.ticksFor(250),
      run: (instance) => {
        for (const [player, s] of sessions) {
          if (!instance.entities.exists(player)) continue;
          if (
            s.keeper !== null &&
            !(instance.entities.exists(s.keeper) && near(instance, player, s.keeper, config.range + 1))
          )
            close(player);
          else refresh(player);
        }
      },
    }),
  );
  ctx.onPlayerLeave((_instance, entity) => {
    close(entity);
    buyBacks.delete(entity);
  });

  const player = (name: string): EntityId | undefined => ctx.findPlayer(name)?.entity;
  ctx.command({
    name: 'shops:open',
    role: 'admin',
    usage: '<player> <shop>',
    description: 'Opens a shop for a character (no keeper, no range).',
    run: ([who = '', id = '']) => {
      const entity = player(who);
      if (entity === undefined) return { ok: false, output: `No player '${who}' in the world.` };
      const r = open(entity, id);
      return r.ok ? { ok: true, output: `Opened ${id} for ${who}.` } : { ok: false, output: `Refused: ${r.code}.` };
    },
  });
  ctx.command({
    name: 'shops:stock',
    role: 'moderator',
    usage: '<shop>',
    description: "Lists a shop's stock, prices and what is left.",
    run: ([id = '']) => {
      const shop = content.get(id);
      if (shop === undefined) return { ok: false, output: `No shop '${id}' (content/shops/<name>.json).` };
      const lines = shop.stock.map((e, i) => {
        const left = stockLeft(id, shop, i);
        return `${i}: ${e.item} for ${priceOf(shop, i)}${left === null ? '' : ` (${left} left)`}`;
      });
      return { ok: true, output: lines.length === 0 ? `${shop.name} sells nothing.` : lines.join('\n') };
    },
  });

  return {
    config,
    shop: (id) => content.get(id),
    open,
    close,
    buy,
    sell,
    buyBack,
    current: (p) => (sessions.has(p) ? (world.instanceOf(p)?.entities.get(p, OpenShop) ?? undefined) : undefined),
    price: (id, index) => {
      const shop = content.get(id);
      return shop === undefined ? undefined : priceOf(shop, index);
    },
    offer: (id, item) => {
      const shop = content.get(id);
      return shop === undefined ? undefined : offerOf(shop, item);
    },
    left: (id, index) => {
      const shop = content.get(id);
      return shop === undefined || shop.stock[index] === undefined ? undefined : stockLeft(id, shop, index);
    },
  };
});
