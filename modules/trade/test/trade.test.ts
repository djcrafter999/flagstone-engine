import { combat } from '@flagstone-engine/combat';
import { inventory } from '@flagstone-engine/inventory';
import { Bag } from '@flagstone-engine/inventory/shared';
import type { EntityId } from '@flagstone-engine/schema';
import { stats } from '@flagstone-engine/stats';
import { asciiGame, startGame } from '@flagstone-engine/testkit';
import { describe, expect, it } from 'vitest';
import { trade } from '../src/server.ts';
import { TradeCompleted, TradeWindow } from '../src/shared.ts';

const ROOM = ['##############', '#............#', '#............#', '##############'];
const ADMIN = { accountId: null, name: 'console', role: 'admin' } as const;

const files = {
  'content/items/potion.json': { name: 'Potion', stackable: true, value: 10 },
  'content/items/sword.json': { name: 'Sword', value: 40 },
};

async function game(bagSlots = 20) {
  const world = await startGame(
    asciiGame(ROOM, {
      config: {
        modules: [
          [stats, {}],
          [inventory, { bagSlots }],
          [combat, {}],
          [trade, {}],
        ],
        server: { lingerMs: 0 },
      },
      files,
    }),
  );
  const ada = await world.bot('ada');
  const bob = await world.bot('bob');
  const a = ada.self().id as EntityId;
  const b = bob.self().id as EntityId;
  const modules = world.server.modules;
  return { world, ada, bob, a, b, api: modules.use('trade'), inv: modules.use('inventory') };
}

/** Bag slot of the first stack of an item. */
const slotOf = (world: Awaited<ReturnType<typeof game>>['world'], e: EntityId, item: string): number =>
  world
    .instance()
    ?.entities.get(e, Bag)
    ?.slots.findIndex((s) => s?.item === item) ?? -1;

describe('trade module', () => {
  it('swaps items and currency after two-step confirmation and saves both at once', async () => {
    const { world, ada, bob, a, b, api, inv } = await game();
    inv.give(a, 'test:sword', 1);
    inv.addCurrency(a, 5);
    inv.give(b, 'test:potion', 4);
    inv.addCurrency(b, 100);
    const done: unknown[] = [];
    world.instance()?.events.on(TradeCompleted, (e) => done.push(e));

    expect(await ada.intent('trade:offer', { items: [], currency: 0 })).toEqual({ ok: false, code: 'not_trading' });
    expect(await ada.intent('trade:request', { entity: a })).toEqual({ ok: false, code: 'not_a_player' });
    expect(await ada.intent('trade:request', { entity: b })).toEqual({ ok: true });
    expect(bob.events().some((e) => e.name === 'trade:requested')).toBe(true);
    expect(await bob.intent('trade:answer', { entity: b, accept: true })).toEqual({ ok: false, code: 'no_request' });
    expect(await bob.intent('trade:answer', { entity: a, accept: true })).toEqual({ ok: true });
    await world.advance({ ticks: 1 });
    expect(ada.self().get(TradeWindow)?.partnerName).toBe('bob');

    const sword = slotOf(world, a, 'test:sword');
    const potions = slotOf(world, b, 'test:potion');
    expect(await ada.intent('trade:offer', { items: [{ slot: sword, count: 2 }], currency: 0 })).toEqual({
      ok: false,
      code: 'not_in_bag',
    });
    expect(await ada.intent('trade:offer', { items: [{ slot: sword, count: 1 }], currency: 50 })).toEqual({
      ok: false,
      code: 'too_poor',
    });
    expect(await ada.intent('trade:offer', { items: [{ slot: sword, count: 1 }], currency: 5 })).toEqual({ ok: true });
    expect(await bob.intent('trade:offer', { items: [{ slot: potions, count: 3 }], currency: 60 })).toEqual({
      ok: true,
    });
    expect(await ada.intent('trade:confirm', {})).toEqual({ ok: false, code: 'not_ready' });
    expect(await ada.intent('trade:ready', {})).toEqual({ ok: true });
    // Changing an offer takes back both sides' agreement.
    expect(await bob.intent('trade:offer', { items: [{ slot: potions, count: 2 }], currency: 60 })).toEqual({
      ok: true,
    });
    expect(api.current(a)?.mine.ready).toBe(false);
    expect(await ada.intent('trade:ready', {})).toEqual({ ok: true });
    expect(await bob.intent('trade:ready', {})).toEqual({ ok: true });
    expect(api.current(a)?.stage).toBe('confirm');
    expect(await ada.intent('trade:confirm', {})).toEqual({ ok: true });
    expect(inv.count(b, 'test:sword')).toBe(0);
    expect(await bob.intent('trade:confirm', {})).toEqual({ ok: true });

    expect(inv.count(a, 'test:sword')).toBe(0);
    expect(inv.count(a, 'test:potion')).toBe(2);
    expect(inv.currency(a)).toBe(60);
    expect(inv.count(b, 'test:sword')).toBe(1);
    expect(inv.count(b, 'test:potion')).toBe(2);
    expect(inv.currency(b)).toBe(45);
    expect(api.current(a)).toBeUndefined();
    expect(done).toHaveLength(1);
    // Saved at once, before any interval save.
    const saved = (name: string) => JSON.stringify(world.storage.characterByName(name)?.components ?? {});
    expect(saved('ada')).toContain('"currency":60');
    expect(saved('bob')).toContain('test:sword');
    expect(world.server.runCommand('trade:show', ADMIN).output).toBe('No trades in progress.');
  });

  it('refuses a swap that does not fit, and keeps both bags', async () => {
    const { world, ada, bob, a, b, inv } = await game(1);
    inv.give(a, 'test:sword', 1);
    inv.give(b, 'test:potion', 2);
    await ada.intent('trade:request', { entity: b });
    await bob.intent('trade:answer', { entity: a, accept: true });
    // Bob's potions would need Ada's only slot, which keeps her sword.
    await bob.intent('trade:offer', { items: [{ slot: 0, count: 2 }], currency: 0 });
    for (const bot of [ada, bob]) await bot.intent('trade:ready', {});
    await ada.intent('trade:confirm', {});
    expect(await bob.intent('trade:confirm', {})).toEqual({ ok: false, code: 'bag_full' });
    expect(inv.count(a, 'test:sword')).toBe(1);
    expect(inv.count(b, 'test:potion')).toBe(2);
    expect(world.server.modules.use('trade').current(a)?.stage).toBe('offer');
  });

  it('a bag change during the trade resets agreement; walking away or leaving cancels', async () => {
    const { world, ada, bob, a, b, api, inv } = await game();
    inv.give(a, 'test:potion', 3);
    await ada.intent('trade:request', { entity: b });
    // Bob asking back counts as yes.
    expect(await bob.intent('trade:request', { entity: a })).toEqual({ ok: true });
    await ada.intent('trade:offer', { items: [{ slot: slotOf(world, a, 'test:potion'), count: 3 }], currency: 0 });
    for (const bot of [ada, bob]) await bot.intent('trade:ready', {});
    expect(api.current(b)?.stage).toBe('confirm');
    inv.take(a, 'test:potion', 1);
    expect(api.current(b)?.stage).toBe('offer');
    expect(api.current(b)?.theirs.items).toEqual([]);
    expect(await ada.intent('trade:request', { entity: b })).toEqual({ ok: false, code: 'busy' });

    await bob.moveTo(12, 2);
    await world.advance({ ms: 500 });
    expect(api.current(a)).toBeUndefined();
    expect(ada.events().some((e) => e.name === 'trade:cancelled')).toBe(true);
    expect(await ada.intent('trade:request', { entity: b })).toEqual({ ok: false, code: 'too_far' });

    await bob.moveTo(2, 1);
    await ada.intent('trade:request', { entity: b });
    await bob.intent('trade:answer', { entity: a, accept: true });
    expect(api.current(a)).toBeDefined();
    // Ada has confirmed when bob disconnects: nothing moves.
    await ada.intent('trade:offer', { items: [{ slot: slotOf(world, a, 'test:potion'), count: 2 }], currency: 0 });
    for (const bot of [ada, bob]) await bot.intent('trade:ready', {});
    expect(await ada.intent('trade:confirm', {})).toEqual({ ok: true });
    bob.close();
    await world.advance({ ticks: 2 });
    expect(api.current(a)).toBeUndefined();
    expect(inv.count(a, 'test:potion')).toBe(2);
    world.restart();
    const back = await world.bot('bob');
    expect(world.server.modules.use('inventory').count(back.self().id as EntityId, 'test:potion')).toBe(0);
  });
});
