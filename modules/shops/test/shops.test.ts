import { dialogue } from '@flagstone-engine/dialogue';
import { OpenDialogue } from '@flagstone-engine/dialogue/shared';
import { inventory } from '@flagstone-engine/inventory';
import { Bag } from '@flagstone-engine/inventory/shared';
import { npc } from '@flagstone-engine/npc';
import type { EntityId } from '@flagstone-engine/schema';
import { stats } from '@flagstone-engine/stats';
import { asciiGame, startGame } from '@flagstone-engine/testkit';
import { describe, expect, it } from 'vitest';
import { shops } from '../src/server.ts';
import { ItemBought, ItemSold, OpenShop } from '../src/shared.ts';

// Player starts at (1,1); the trader stands at (3,1).
const ROOM = ['############', '#..........#', '#..........#', '############'];
const ADMIN = { accountId: null, name: 'console', role: 'admin' } as const;

const files = (extra: Record<string, unknown> = {}) => ({
  'content/sprites/body.sprite.json': {
    image: 'hero.png',
    frameWidth: 16,
    frameHeight: 16,
    animations: { idle: { frames: [0], ms: 100 } },
  },
  'content/npcs/trader.json': { name: 'Trader', sprite: 'test:body', attackable: false },
  'content/items/potion.json': { name: 'Potion', stackable: true, value: 10 },
  'content/items/sword.json': { name: 'Sword', value: 40, tags: ['weapon'] },
  'content/items/rock.json': { name: 'Rock', stackable: true },
  'content/items/gem.json': { name: 'Gem', stackable: true, value: 30, tags: ['valuable'] },
  'content/shops/general.json': {
    name: 'General Store',
    stock: [{ item: 'test:potion' }, { item: 'test:sword', price: 100, count: 1, restockMs: 2000 }],
    buys: { items: ['test:potion'], tags: ['weapon'] },
  },
  'content/maps/map/entities.json': [{ id: 'trader', type: 'npc_spawner', x: 3, y: 1, props: { npc: 'test:trader' } }],
  'content/dialogues/trader.json': {
    npc: 'test:trader',
    start: 'hello',
    nodes: {
      hello: { text: 'Buying or selling?', choices: [{ text: 'Show me.', do: [{ openShop: 'test:general' }] }] },
    },
  },
  ...extra,
});

async function game(extra: Record<string, unknown> = {}, bagSlots = 20) {
  const world = await startGame(
    asciiGame(ROOM, {
      config: {
        modules: [
          [stats, {}],
          [inventory, { bagSlots }],
          [npc, {}],
          [shops, {}],
          [dialogue, {}],
        ],
        server: { lingerMs: 0 },
      },
      files: files(extra),
    }),
  );
  const modules = world.server.modules;
  return { world, api: modules.use('shops'), inv: modules.use('inventory'), npcs: modules.use('npc') };
}

describe('shops module', () => {
  it('sells, buys from the bag, limits and restocks stock, and buys back', async () => {
    const { world, api, inv } = await game();
    const ada = await world.bot('ada');
    const me = ada.self().id as EntityId;
    const instance = world.instance();
    if (instance === undefined) throw new Error('no instance');
    const trades: unknown[] = [];
    instance.events.on(ItemBought, (e) => trades.push(['bought', e.item, e.count, e.total]));
    instance.events.on(ItemSold, (e) => trades.push(['sold', e.item, e.count, e.total]));

    expect(api.buy(me, 0)).toEqual({ ok: false, code: 'no_shop_open' });
    expect(api.open(me, 'test:nope')).toEqual({ ok: false, code: 'unknown_shop' });
    expect(api.open(me, 'test:general').ok).toBe(true);
    expect(api.price('test:general', 0)).toBe(10);
    expect(api.buy(me, 0)).toEqual({ ok: false, code: 'too_poor' });

    inv.addCurrency(me, 250);
    expect(api.buy(me, 0, 3).ok).toBe(true);
    expect(inv.count(me, 'test:potion')).toBe(3);
    expect(inv.currency(me)).toBe(220);

    // Limited stock: one sword, back two seconds after it sold.
    expect(api.buy(me, 1).ok).toBe(true);
    expect(api.left('test:general', 1)).toBe(0);
    expect(api.buy(me, 1)).toEqual({ ok: false, code: 'sold_out' });
    await world.advance({ ms: 2100 });
    expect(api.left('test:general', 1)).toBe(1);

    // Selling: half the value; only what the shop buys (items list or tags).
    const bag = () => instance.entities.get(me, OpenShop);
    await world.advance({ ms: 300 });
    expect(bag()?.offers).toEqual({ 'test:potion': 5, 'test:sword': 20 });
    inv.give(me, 'test:gem', 1);
    inv.give(me, 'test:rock', 1);
    const slotOf = (item: string): number =>
      instance.entities.get(me, Bag)?.slots.findIndex((s) => s?.item === item) ?? -1;
    expect(api.sell(me, slotOf('test:gem'))).toEqual({ ok: false, code: 'not_bought_here' });
    expect(api.sell(me, slotOf('test:rock'))).toEqual({ ok: false, code: 'not_bought_here' });
    expect(api.sell(me, 19)).toEqual({ ok: false, code: 'empty_slot' });
    expect(api.sell(me, slotOf('test:potion'), 2).ok).toBe(true);
    expect(api.sell(me, slotOf('test:sword')).ok).toBe(true);
    expect(inv.count(me, 'test:potion')).toBe(1);
    expect(inv.currency(me)).toBe(120 + 10 + 20);
    expect(bag()?.buyBack).toEqual([
      { item: 'test:sword', count: 1, price: 20 },
      { item: 'test:potion', count: 2, price: 10 },
    ]);
    // Buy back at the price paid.
    expect(api.buyBack(me, 1).ok).toBe(true);
    expect(inv.count(me, 'test:potion')).toBe(3);
    expect(inv.currency(me)).toBe(140);
    expect(bag()?.buyBack).toEqual([{ item: 'test:sword', count: 1, price: 20 }]);
    expect(api.buyBack(me, 5)).toEqual({ ok: false, code: 'no_such_item' });

    expect(trades).toEqual([
      ['bought', 'test:potion', 3, 30],
      ['bought', 'test:sword', 1, 100],
      ['sold', 'test:potion', 2, 10],
      ['sold', 'test:sword', 1, 20],
      ['bought', 'test:potion', 2, 10],
    ]);
    api.close(me);
    expect(bag()).toBeNull();
    expect(api.current(me)).toBeUndefined();
  });

  it('refuses a purchase that does not fit, all or nothing', async () => {
    const { world, api, inv } = await game({}, 1);
    const ada = await world.bot('ada');
    const me = ada.self().id as EntityId;
    inv.give(me, 'test:rock', 1);
    inv.addCurrency(me, 500);
    api.open(me, 'test:general');
    expect(api.buy(me, 1)).toEqual({ ok: false, code: 'bag_full' });
    expect(inv.currency(me)).toBe(500);
    expect(api.left('test:general', 1)).toBe(1);
  });

  it('opens from a dialogue with the speaker as keeper, and closes out of range', async () => {
    const { world, inv, npcs } = await game();
    const ada = await world.bot('ada');
    const me = ada.self().id as EntityId;
    const instance = world.instance();
    if (instance === undefined) throw new Error('no instance');
    await world.advance({ ms: 1000 });
    const trader = npcs.list(instance)[0];
    if (trader === undefined) throw new Error('no trader');
    inv.addCurrency(me, 50);
    expect(await ada.intent('dialogue:talk', { entity: trader })).toEqual({ ok: true });
    expect(await ada.intent('dialogue:choose', { choice: 0 })).toEqual({ ok: true });
    await world.advance({ ticks: 1 });
    const open = ada.self().get(OpenShop);
    expect(open?.name).toBe('General Store');
    expect(open?.keeper).toBe(trader);
    expect(ada.self().get(OpenDialogue) ?? null).toBeNull();
    expect(await ada.intent('shops:buy', { index: 0, count: 2 })).toEqual({ ok: true });
    expect(inv.count(me, 'test:potion')).toBe(2);
    expect(await ada.intent('shops:buy', { index: 0, count: 99 })).toEqual({ ok: false, code: 'too_poor' });
    expect(await ada.intent('shops:sell', { slot: 300, count: 1 })).toMatchObject({ ok: false });
    await ada.moveTo(10, 2);
    await world.advance({ ms: 500 });
    expect(ada.self().get(OpenShop) ?? null).toBeNull();
  });

  it('lists stock from the console', async () => {
    const { world } = await game();
    const r = await world.server.runCommand('shops:stock test:general', ADMIN);
    expect(r.output).toContain('1: test:sword for 100 (1 left)');
  });
});
