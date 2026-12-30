import { headlessClient } from '@flagstone-engine/client';
import type { EntityId } from '@flagstone-engine/schema';
import { clientContent, defineServer } from '@flagstone-engine/server';
import { defineModule, defineScript, Name, Position } from '@flagstone-engine/sim';
import { stats } from '@flagstone-engine/stats';
import { asciiGame, startGame } from '@flagstone-engine/testkit';
import { describe, expect, it } from 'vitest';
import { inventory as inventoryClient } from '../src/client.ts';
import { inventory } from '../src/server.ts';
import {
  Bag,
  bagOps,
  Container,
  ContainerWindow,
  DropIntent,
  Equipment,
  GroundItem,
  ItemAdded,
  ItemRemoved,
  ItemSchema,
} from '../src/shared.ts';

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

describe('map persistence', () => {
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

describe('containers of a module of its own', () => {
  it('an entity becomes a container by its kind; who may open it and what goes in is up to the module', async () => {
    // A chest at (2, 1) with loot in it that only players with a sword open.
    const vault = defineServer(
      defineModule({ id: 'vault', version: '1.0.0', dependsOn: ['inventory'] }),
      (ctx): Record<string, never> => {
        const inv = ctx.use('inventory');
        const instance = ctx.world.instances.list()[0];
        if (instance === undefined) throw new Error('no map');
        const chest = instance.entities.create();
        instance.entities.set(chest, Position, { x: 2, y: 1, floor: 0, facing: 'south' });
        inv.containers.addKind({
          slots: (_instance, entity) => (entity === chest ? 2 : undefined),
          refuse: (_instance, player) => (inv.count(player, 'test:sword') > 0 ? undefined : 'locked'),
        });
        inv.containers.put(chest, 'test:potion', 7);
        return {};
      },
    );
    const { world, api } = await game([
      [inventory, { bagSlots: 4 }],
      [vault, {}],
    ]);
    const bot = await world.bot('ada');
    const me = bot.self().id as EntityId;
    const chest = world.instance()?.entities.with(Container)[0] as EntityId;
    expect(api.containers.slots(chest)).toEqual([
      { item: 'test:potion', count: 5 },
      { item: 'test:potion', count: 2 },
    ]);
    expect(api.containers.slots(me)).toBeUndefined();
    expect(api.containers.open(me, chest)).toEqual({ ok: false, code: 'locked' });
    api.give(me, 'test:sword');
    expect(api.containers.open(me, chest)).toEqual({ ok: true });
    expect(api.containers.opened(me)).toBe(chest);
    // Put, take and what cannot be done.
    expect(api.containers.take(chest, 'test:potion', 6)).toBe(true);
    expect(api.containers.take(chest, 'test:potion', 2)).toBe(false);
    expect(api.containers.take(chest, 'test:potion', -1)).toBe(false);
    expect(api.containers.put(chest, 'test:nothing', 2)).toBe(2);
    expect(api.containers.put(chest, 'test:potion', -3)).toBe(-3);
    expect(api.containers.put(chest, 'test:potion', 1.5)).toBe(1.5);
    expect(api.containers.slots(chest)).toEqual([{ item: 'test:potion', count: 1 }, null]);
    await world.advance({ ticks: 1 });
    // Without a name the window says what it is.
    expect(bot.self().get(ContainerWindow)).toMatchObject({ name: 'Container', slots: [{ count: 1 }, null] });
    // The window follows a change of access within a quarter of a second.
    api.take(me, 'test:sword');
    await world.advance({ ticks: 6 });
    expect(bot.self().get(ContainerWindow)).toBeNull();
    api.containers.close(me);
    expect(api.containers.opened(me)).toBeNull();
    world.close();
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

  it('a character comes back with the health its gear and other modules allow, and no more', async () => {
    // Set up before inventory: takes 5 health from whoever enters, and may add a bonus after that.
    let bonus = 10;
    const blessing = defineServer(defineModule({ id: 'blessing', version: '1.0.0', dependsOn: ['stats'] }), (ctx) => {
      ctx.onPlayerEnter((_instance, entity) => {
        ctx.use('stats').change(entity, 'health', -5);
        if (bonus > 0) ctx.use('stats').addModifier(entity, { source: 'blessing', target: 'health', add: bonus });
      });
      return {};
    });
    const world = await startGame(
      asciiGame(ROOM, {
        config: {
          modules: [
            [stats, { resources: { health: { base: 60, public: true, color: '#e04848' } } }],
            [blessing, {}],
            [inventory, {}],
          ],
          server: { lingerMs: 0 },
        },
        files: {
          'content/items/helm.json': { name: 'Helm', slot: 'head', modifiers: [{ target: 'health', add: 20 }] },
        },
      }),
    );
    const enter = async () => {
      const bot = await world.bot('ada');
      const me = bot.self().id as EntityId;
      return { bot, me, health: () => world.server.modules.use('stats').resource(me, 'health') };
    };
    const first = await enter();
    world.server.modules.use('inventory').give(first.me, 'test:helm');
    expect(await first.bot.intent('inventory:move', { from: { bag: 0 }, to: { equip: 'head' } })).toEqual({ ok: true });
    world.server.modules.use('stats').restore(first.me);
    expect(first.health()).toEqual({ current: 90, max: 90 });

    // 90 saved, 5 lost at the door: not cut to the 60 without gear and blessing.
    world.restart();
    const second = await enter();
    expect(second.health()).toEqual({ current: 85, max: 90 });

    // Without the blessing, the maximum is 80 and cuts what was saved.
    bonus = 0;
    world.restart();
    const third = await enter();
    expect(third.health()).toEqual({ current: 80, max: 80 });
    // From then on the maximum counts as ever: the helm comes off.
    expect(await third.bot.intent('inventory:move', { from: { equip: 'head' }, to: { bag: 0 } })).toEqual({ ok: true });
    expect(third.health()).toEqual({ current: 60, max: 60 });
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

describe('refusing a drop', () => {
  it('a module keeps one item in the bag, by what is in the slot', async () => {
    const soulbound = defineServer(
      defineModule({ id: 'soulbound', version: '1.0.0', dependsOn: ['inventory'] }),
      (ctx): Record<string, never> => {
        const inv = ctx.use('inventory');
        ctx.guard(DropIntent, (_instance, entity, { bag }) =>
          inv.slots(entity)[bag]?.item === 'test:sword' ? 'soulbound' : undefined,
        );
        return {};
      },
    );
    const { world, api } = await game([
      [inventory, {}],
      [soulbound, {}],
    ]);
    const bot = await world.bot('ada');
    const me = bot.self().id as EntityId;
    expect(api.slots(me)).toEqual(Array.from({ length: 20 }, () => null));
    api.give(me, 'test:sword');
    api.give(me, 'test:potion', 2);
    expect(await bot.intent('inventory:drop', { bag: 0 })).toEqual({ ok: false, code: 'soulbound' });
    expect(api.slots(me).slice(0, 3)).toEqual([
      { item: 'test:sword', count: 1 },
      { item: 'test:potion', count: 2 },
      null,
    ]);
    expect(await bot.intent('inventory:drop', { bag: 1 })).toEqual({ ok: true });
    expect(api.slots(me)[1]).toBeNull();
    expect([...(world.instance()?.entities.with(GroundItem) ?? [])]).toHaveLength(1);
    expect(api.slots(999_999 as EntityId)).toEqual([]);
    world.close();
  });
});

describe('replacing an item', () => {
  it('puts the new item in the same slot, or changes nothing', async () => {
    const { world, api } = await game([[inventory, {}]]);
    const bot = await world.bot('ada');
    const me = bot.self().id as EntityId;
    const log: string[] = [];
    world.server.world.onEvent(ItemRemoved, (_i, e) => log.push(`-${e.count} ${e.item}`));
    world.server.world.onEvent(ItemAdded, (_i, e) => log.push(`+${e.count} ${e.item}`));
    api.give(me, 'test:hat');
    api.give(me, 'test:sword');
    api.give(me, 'test:potion', 3);
    await world.advance({ ticks: 1 });
    log.length = 0;

    expect(api.replace(me, 0, 'test:sword')).toBe(true);
    await world.advance({ ticks: 1 });
    expect(log).toEqual(['-1 test:hat', '+1 test:sword']);
    expect(api.replace(me, 1, 'test:potion', 5)).toBe(true);
    const now = [
      { item: 'test:sword', count: 1 },
      { item: 'test:potion', count: 5 },
      { item: 'test:potion', count: 3 },
      null,
    ];
    expect(api.slots(me).slice(0, 4)).toEqual(now);

    expect(api.replace(me, 3, 'test:hat')).toBe(false); // empty slot
    expect(api.replace(me, -1, 'test:hat')).toBe(false);
    expect(api.replace(me, 20, 'test:hat')).toBe(false);
    expect(api.replace(me, 0, 'test:nothing')).toBe(false);
    expect(api.replace(me, 2, 'test:hat')).toBe(false); // three hats do not fit in a slot
    expect(api.replace(me, 0, 'test:potion', 6)).toBe(false);
    expect(api.replace(me, 0, 'test:potion', 0)).toBe(false);
    expect(api.slots(me).slice(0, 4)).toEqual(now);
    world.close();
  });
});

describe('names of items on the ground', () => {
  async function tags(items: { id: number; x: number }[]) {
    const { world } = await game([[inventory, {}]], { mapText: { names: 12 } });
    const page = headlessClient({
      content: clientContent(world.server.project, 0, world.server.modules.contentTypes),
      modules: [[inventoryClient, {}]],
    });
    world.close();
    for (const { id, x } of items)
      page.mirror.entities.set(id, {
        [Position.id]: { x, y: 1, floor: 0, facing: 'south' },
        [GroundItem.id]: { item: 'test:hat', count: 1, owners: [], ownedMs: 0, leftMs: 1000 },
      });
    // Piles are known from the frame before.
    const decorate = () => items.map(({ id }) => page.decorate(id)[0]);
    decorate();
    page.frame(0);
    return decorate();
  }

  it('leaves an item that lies alone as it was', async () => {
    expect(
      await tags([
        { id: 1, x: 1 },
        { id: 2, x: 2 },
      ]),
    ).toEqual([undefined, undefined]);
  });

  it('stacks up to four names from the tile, first picked up at the bottom', async () => {
    const at = (labelOffset: number) => ({ labelFrom: 'tile', labelOffset });
    expect(await tags([7, 3, 5, 4].map((id) => ({ id, x: 1 })))).toEqual([at(48), at(0), at(32), at(16)]);
  });

  it('counts the rest above them', async () => {
    const made = await tags([1, 2, 3, 4, 5, 6, 7].map((id) => ({ id, x: 1 })));
    expect(made.slice(3)).toEqual([
      { labelFrom: 'tile', labelOffset: 48 },
      { labelFrom: 'tile', labelOffset: 64, label: '+3 more' },
      { label: '' },
      { label: '' },
    ]);
  });
});
