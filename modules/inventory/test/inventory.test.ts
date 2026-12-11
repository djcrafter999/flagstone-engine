import type { EntityId } from '@flagstone-engine/schema';
import { defineScript, Name } from '@flagstone-engine/sim';
import { stats } from '@flagstone-engine/stats';
import { asciiGame, startGame } from '@flagstone-engine/testkit';
import { describe, expect, it } from 'vitest';
import { inventory } from '../src/server.ts';
import { Bag, bagOps, Equipment, GroundItem, ItemSchema } from '../src/shared.ts';

const ROOM = ['#######', '#.....#', '#.....#', '#######'];
const ADMIN = { accountId: null, name: 'console', role: 'admin' } as const;
const FILES = {
  'content/items/potion.json': { name: 'Potion', stackable: true, maxStack: 5, onUse: 'test:drink' },
  'content/items/sword.json': { name: 'Sword', slot: 'main_hand', modifiers: [{ target: 'strength', add: 3 }] },
  'content/items/hat.json': { name: 'Hat', slot: 'head' },
  'content/loot_tables/rat.json': {
    rolls: 2,
    entries: [{ item: 'test:potion', weight: 1, min: 1, max: 2 }],
    always: [{ item: 'test:hat', chance: 1 }],
    currency: { min: 3, max: 3 },
  },
};
const drunk: unknown[] = [];
const drink = defineScript<{ user: number; item: string }>('test:drink', (_ctx, args) => drunk.push(args));

async function game(modules: unknown[], config: Record<string, unknown> = {}) {
  const world = await startGame(
    asciiGame(ROOM, { config: { modules, server: { lingerMs: 0 }, ...config }, files: FILES }),
    { scripts: [drink] },
  );
  return { world, api: world.server.modules.use('inventory') };
}

describe('M8 acceptance: map persistence', () => {
  it('a dropped item on a persistent map survives a restart; on a non-persistent map it does not', async () => {
    const world = await startGame(
      asciiGame(ROOM, {
        config: { modules: [[inventory, {}]], server: { lingerMs: 0 } },
        files: FILES,
        maps: { vault: { rows: ROOM, persistence: { entities: true } } },
      }),
    );
    const api = world.server.modules.use('inventory');
    const bot = await world.bot('ada');
    const me = bot.self().id as EntityId;
    api.give(me, 'test:sword');
    api.give(me, 'test:hat');
    // The sword is dropped on the start map (not persistent)...
    expect(await bot.intent('inventory:drop', { bag: 0 })).toEqual({ ok: true });
    // ...and the hat in the vault (persistence.entities).
    world.command('teleport ada 2 1 0 test:vault');
    await bot.waitFor(() => bot.mapId() === 'test:vault', { what: 'the vault' });
    expect(await bot.intent('inventory:drop', { bag: 1 })).toEqual({ ok: true });
    const ground = (map: string) =>
      [...(world.instance(map)?.entities.with(GroundItem) ?? [])].map(
        (id) => world.instance(map)?.entities.get(id, GroundItem)?.item,
      );
    expect(ground('test:map')).toEqual(['test:sword']);
    expect(ground('test:vault')).toEqual(['test:hat']);

    world.restart();
    expect(ground('test:map')).toEqual([]);
    expect(ground('test:vault')).toEqual(['test:hat']);
    // An admin can forget a map's saved state.
    expect(world.command('instance reset test:vault').ok).toBe(true);
    world.restart();
    expect(ground('test:vault')).toEqual([]);
    world.close();
  });
});

describe('bag arithmetic', () => {
  it('fills stacks first, then empty slots, and takes from the end', () => {
    const potion = ItemSchema.parse({ name: 'P', stackable: true, maxStack: 5 });
    const r = bagOps.add([{ item: 'p', count: 4 }, null, null], 'p', 7, potion);
    expect(r).toEqual({
      slots: [
        { item: 'p', count: 5 },
        { item: 'p', count: 5 },
        { item: 'p', count: 1 },
      ],
      left: 0,
    });
    expect(bagOps.add([null], 's', 2, ItemSchema.parse({ name: 'S' })).left).toBe(1);
    expect(bagOps.take(r.slots, 'p', 3)).toEqual([{ item: 'p', count: 5 }, { item: 'p', count: 3 }, null]);
    expect(bagOps.take(r.slots, 'p', 12)).toBeNull();
  });
});

describe('inventory module (alone)', () => {
  it('reports items in bags and on the ground, so a live editor cannot remove them', async () => {
    const { world, api } = await game([[inventory, { bagSlots: 4 }]]);
    const bot = await world.bot('ada');
    api.give(bot.self().id as EntityId, 'test:sword');
    const editor = await world.editor('ed');
    const removeSword = [{ op: 'removeContent', type: 'items', id: 'test:sword' }];
    const refused = await editor.edit(removeSword);
    expect(refused).toMatchObject({ ok: false, problems: [{ code: 'TW1070' }] });
    expect(refused.problems[0]?.message).toContain("ada's inventory");
    expect(world.server.modules.contentUsers('items', 'test:hat')).toEqual([]);
    // Not in use, but a loot table names it: refused by validation, as in `flagstone validate`.
    expect(await editor.edit([{ op: 'removeContent', type: 'items', id: 'test:hat' }])).toMatchObject({
      ok: false,
      problems: [{ code: 'TW1212' }],
    });
    expect(world.server.project.content.get('items')?.has('test:hat')).toBe(true);
    world.close();
  });

  it('gives, uses, equips, drops and picks up items', async () => {
    const { world, api } = await game([[inventory, { bagSlots: 4 }]]);
    const bot = await world.bot('ada');
    const me = bot.self().id as EntityId;
    expect(api.give(me, 'test:potion', 7)).toBe(0);
    expect(api.give(me, 'test:sword')).toBe(0);
    expect(api.count(me, 'test:potion')).toBe(7);
    expect(api.give(me, 'test:hat', 3)).toBe(2);
    expect(await bot.intent('inventory:use', { bag: 0 })).toEqual({ ok: true });
    expect(drunk).toEqual([{ user: me, item: 'test:potion', slot: 0 }]);
    expect(api.count(me, 'test:potion')).toBe(6);
    expect(await bot.intent('inventory:use', { bag: 2 })).toMatchObject({ ok: false, code: 'not_usable' });

    expect(await bot.intent('inventory:move', { from: { bag: 2 }, to: { equip: 'head' } })).toMatchObject({
      ok: false,
      code: 'wrong_slot',
    });
    expect(await bot.intent('inventory:move', { from: { bag: 2 }, to: { equip: 'main_hand' } })).toEqual({ ok: true });
    expect(api.equipped(me)).toEqual({ main_hand: 'test:sword' });
    expect(bot.self().components[Equipment.id]).toEqual({ slots: { main_hand: 'test:sword' } });

    expect(await bot.intent('inventory:drop', { bag: 1, count: 1 })).toEqual({ ok: true });
    await world.advance({ ticks: 1 });
    const ground = bot.entities().find((e) => e.components[GroundItem.id] !== undefined);
    expect(ground?.name).toBe('Potion');
    expect(await bot.intent('inventory:pickUp', { entity: ground?.id })).toEqual({ ok: true });
    expect(api.count(me, 'test:potion')).toBe(6);
    expect(bot.self().components[Bag.id]).toMatchObject({ currency: 0 });
    world.close();
  });

  it('drops loot owned by the killers for a while, then lets anyone have it, then decays', async () => {
    const { world, api } = await game([[inventory, { ownershipMs: 2000, decayMs: 5000 }]]);
    const ada = await world.bot('ada');
    const bob = await world.bot('bob');
    const instance = world.server.world.instances.list()[0];
    if (instance === undefined) throw new Error('no instance');
    const at = { ...ada.self(), floor: 0 };
    const loot = api.dropLoot(instance, { x: at.x, y: at.y, floor: 0 }, 'test:rat', ['ada']);
    expect(loot.length).toBeGreaterThanOrEqual(4);
    const coins = loot.find((id) => instance.entities.get(id, GroundItem)?.item === null);
    if (coins === undefined) throw new Error('no coins');
    expect(instance.entities.get(coins, Name)).toEqual({ name: '3 gold' });
    await bob.moveTo(at.x + 1, at.y);
    expect(await bob.intent('inventory:pickUp', { entity: coins })).toMatchObject({ ok: false, code: 'not_yours' });
    expect(await ada.intent('inventory:pickUp', { entity: coins })).toEqual({ ok: true });
    expect(api.currency(ada.self().id as EntityId)).toBe(3);
    const hat = loot.find((id) => instance.entities.get(id, GroundItem)?.item === 'test:hat');
    await world.advance({ seconds: 3 });
    expect(await bob.intent('inventory:pickUp', { entity: hat })).toEqual({ ok: true });
    await world.advance({ seconds: 4 });
    expect(instance.entities.with(GroundItem)).toEqual([]);
    expect(api.addCurrency(ada.self().id as EntityId, -5)).toBe(false);
    expect(api.addCurrency(ada.self().id as EntityId, -2)).toBe(true);
    world.close();
  });

  it('keeps bags and equipment across a restart and has admin commands', async () => {
    const { world, api } = await game([[inventory, {}]]);
    const bot = await world.bot('ada');
    api.give(bot.self().id as EntityId, 'test:hat');
    await bot.intent('inventory:move', { from: { bag: 0 }, to: { equip: 'head' } });
    expect(world.server.runCommand('inventory:give ada test:potion 2', ADMIN)).toMatchObject({ ok: true });
    bot.close();
    await world.advance({ ticks: 1 });
    world.restart();
    const again = await world.bot('ada');
    const me = again.self().id as EntityId;
    expect(world.server.modules.use('inventory').equipped(me)).toEqual({ head: 'test:hat' });
    expect(world.server.modules.use('inventory').count(me, 'test:potion')).toBe(2);
    expect(world.server.runCommand('inventory:show ada', ADMIN).output).toContain('test:potion x2');
    expect(world.server.runCommand('inventory:give ada test:nope', ADMIN).ok).toBe(false);
    world.close();
  });
});

describe('inventory with stats', () => {
  it('equipment adds its stat modifiers, also after entering again', async () => {
    const { world, api } = await game([
      [stats, {}],
      [inventory, {}],
    ]);
    const bot = await world.bot('ada');
    const me = bot.self().id as EntityId;
    const s = world.server.modules.use('stats');
    api.give(me, 'test:sword');
    await bot.intent('inventory:move', { from: { bag: 0 }, to: { equip: 'main_hand' } });
    expect(s.value(me, 'strength')).toBe(8);
    await bot.intent('inventory:move', { from: { equip: 'main_hand' }, to: { bag: 3 } });
    expect(s.value(me, 'strength')).toBe(5);
    await bot.intent('inventory:move', { from: { bag: 3 }, to: { equip: 'main_hand' } });
    bot.close();
    await world.advance({ ticks: 1 });
    const again = await world.bot('ada');
    expect(s.value(again.self().id as EntityId, 'strength')).toBe(8);
    world.close();
  });
});
