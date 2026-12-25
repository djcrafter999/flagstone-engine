import { guilds } from '@flagstone-engine/guilds';
import { inventory } from '@flagstone-engine/inventory';
import {
  Bag,
  type BagValue,
  Container,
  ContainerWindow,
  GroundItem,
  ItemAdded,
  ItemRemoved,
  ItemStored,
  ItemTaken,
  StoreIntent,
} from '@flagstone-engine/inventory/shared';
import type { EntityId } from '@flagstone-engine/schema';
import { defineServer, SqliteStorage } from '@flagstone-engine/server';
import { defineModule, type MapInstance } from '@flagstone-engine/sim';
import { asciiGame, startGame, type TestWorld } from '@flagstone-engine/testkit';
import { describe, expect, it } from 'vitest';
import { building } from '../src/server.ts';
import { Built } from '../src/shared.ts';

type Bot = Awaited<ReturnType<TestWorld['bot']>>;

// Start at (1,1). A plot covers (6..8, 1..2).
const ROOM = ['############', '#..........#', '#..........#', '#..........#', '############'];
const PLOT = { id: 'lot', type: 'building_plot', x: 6, y: 1, props: { width: 3, height: 2 } };
const LOT = ['test:map#shared', 'lot'] as const;
const chestOf = (slots: number | undefined) => ({
  name: 'Chest',
  object: { sprite: 'test:hero' },
  ...(slots === undefined ? {} : { container: { slots } }),
});

interface Options {
  /** Slots of the chest; null: no container. */
  slots?: number | null;
  bagSlots?: number;
  storage?: SqliteStorage;
}

/** A game that writes down what it hears of items, in order. */
async function game(options: Options = {}) {
  const heard: [string, unknown][] = [];
  const listener = defineServer(
    defineModule({ id: 'ear', version: '1.0.0', dependsOn: ['inventory'] }),
    (ctx): Record<string, never> => {
      for (const def of [ItemAdded, ItemRemoved]) ctx.on(def, (_i, data) => heard.push([def.name, data]));
      for (const def of [ItemStored, ItemTaken]) ctx.on(def, (_i, data) => heard.push([def.name, data]));
      ctx.guard(StoreIntent, (_instance, entity, { from, to }) => {
        const bag = ctx.use('inventory').slots(entity);
        for (const ref of [from, to]) if ('bag' in ref && bag[ref.bag]?.item === 'test:relic') return 'soulbound';
        return undefined;
      });
      return {};
    },
  );
  const slots = options.slots === null ? undefined : (options.slots ?? 3);
  const world = await startGame(
    asciiGame(ROOM, {
      config: {
        modules: [
          [inventory, { bagSlots: options.bagSlots ?? 4 }],
          [guilds, {}],
          [building, {}],
          [listener, {}],
        ],
        server: { lingerMs: 0 },
        startPosition: { x: 1, y: 1 },
      },
      files: {
        'content/items/gem.json': { name: 'Gem', stackable: true, maxStack: 10 },
        'content/items/sword.json': { name: 'Sword' },
        'content/items/relic.json': { name: 'Relic' },
        'content/buildables/chest.json': chestOf(slots),
        'content/buildables/post.json': { name: 'Post', object: { sprite: 'test:hero' } },
      },
      entities: [PLOT],
      persistence: { tiles: true, entities: true },
    }),
    options.storage === undefined ? {} : { storage: options.storage },
  );
  return { world, heard };
}

const use = (world: TestWorld) => world.server.modules.use('inventory');
const inst = (world: TestWorld): MapInstance => {
  const i = world.instance();
  if (i === undefined) throw new Error('no map');
  return i;
};
const idOf = (bot: Bot) => bot.self().id as EntityId;
const charOf = (world: TestWorld, bot: Bot) =>
  `char:${world.server.players().find((p) => p.entity === idOf(bot))?.characterId}`;
const chestIn = (world: TestWorld): EntityId => {
  const id = inst(world).entities.with(Built)[0];
  if (id === undefined) throw new Error('no chest');
  return id;
};
const bagOf = (world: TestWorld, bot: Bot): BagValue['slots'] => inst(world).entities.get(idOf(bot), Bag)?.slots ?? [];
const gem = (count: number) => ({ item: 'test:gem', count });
const sword = { item: 'test:sword', count: 1 };
const bag = (n: number) => ({ bag: n });
const box = (n: number) => ({ container: n });
const open = (world: TestWorld, bot: Bot) => bot.intent('inventory:openContainer', { entity: chestIn(world) });
const store = (world: TestWorld, bot: Bot, from: object, to: object) =>
  bot.intent('inventory:store', { entity: chestIn(world), from, to });
const place = (bot: Bot, x: number, y: number) =>
  bot.intent('building:place', { buildable: 'test:chest', x, y, floor: 0 });
const OK = { ok: true };
const no = (code: string) => ({ ok: false, code });
/** Every one of an item on the map: in bags, containers and on the ground (nothing is dropped here). */
const total = (world: TestWorld, item: string): number => {
  const { entities } = inst(world);
  let n = 0;
  for (const id of entities.ids())
    for (const s of [...(entities.get(id, Bag)?.slots ?? []), ...(entities.get(id, Container)?.slots ?? [])])
      if (s?.item === item) n += s.count;
  return n;
};

describe('containers', () => {
  it('stores, merges, swaps and takes stacks; the window shows it; events tell of it', async () => {
    const { world, heard } = await game();
    const ada = await world.bot('ada');
    expect(await place(ada, 2, 1)).toEqual(OK);
    const chest = chestIn(world);
    expect(use(world).containers.slots(chest)).toEqual([null, null, null]);
    use(world).give(idOf(ada), 'test:gem', 13);
    use(world).give(idOf(ada), 'test:sword');
    expect(bagOf(world, ada)).toEqual([gem(10), gem(3), sword, null]);

    expect(await store(world, ada, bag(0), box(0))).toEqual(no('not_open'));
    expect(await open(world, ada)).toEqual(OK);
    await world.advance({ ticks: 1 });
    expect(ada.self().get(ContainerWindow)).toEqual({
      entity: chest,
      name: 'Chest',
      size: 3,
      slots: [null, null, null],
    });
    heard.length = 0;
    expect(await store(world, ada, bag(1), box(0))).toEqual(OK);
    // Merging stops at a full stack: the rest stays where it was.
    expect(await store(world, ada, bag(0), box(0))).toEqual(OK);
    expect(bagOf(world, ada)).toEqual([gem(3), null, sword, null]);
    expect(await store(world, ada, bag(0), box(0))).toEqual(no('stack_full'));
    const who = { entity: idOf(ada) };
    expect(heard).toEqual([
      ['inventory:itemRemoved', { ...who, ...gem(3) }],
      ['inventory:itemStored', { container: chest, ...who, ...gem(3) }],
      ['inventory:itemRemoved', { ...who, ...gem(7) }],
      ['inventory:itemStored', { container: chest, ...who, ...gem(7) }],
    ]);
    // Swap a sword for the gems, both ways round.
    heard.length = 0;
    expect(await store(world, ada, bag(2), box(0))).toEqual(OK);
    expect(heard.map(([name]) => name.slice('inventory:'.length))).toEqual([
      'itemRemoved',
      'itemStored',
      'itemAdded',
      'itemTaken',
    ]);
    expect(use(world).containers.slots(chest)).toEqual([sword, null, null]);
    expect(await store(world, ada, box(0), bag(2))).toEqual(OK);
    expect(bagOf(world, ada)).toEqual([gem(3), null, sword, null]);
    // Inside the container: moving is neither storing nor taking.
    heard.length = 0;
    expect(await store(world, ada, box(0), box(2))).toEqual(OK);
    expect(await store(world, ada, box(2), box(2))).toEqual(OK);
    expect(heard).toEqual([]);
    await world.advance({ ticks: 1 });
    expect(ada.self().get(ContainerWindow)?.slots).toEqual([null, null, gem(10)]);
    expect(await store(world, ada, box(2), bag(1))).toEqual(OK);
    expect(bagOf(world, ada)).toEqual([gem(3), gem(10), sword, null]);

    for (const [from, to, code] of [
      [box(0), bag(0), 'empty_slot'],
      [bag(3), box(0), 'empty_slot'],
      [bag(0), bag(1), 'bad_slot'],
      [bag(0), box(3), 'bad_slot'],
      [bag(4), box(0), 'bad_slot'],
      [bag(-1), box(0), 'invalid_data'],
      [bag(0), { equip: 'head' }, 'invalid_data'],
    ] as const)
      expect(await store(world, ada, from, to), JSON.stringify([from, to])).toEqual(no(code));
    expect(total(world, 'test:gem')).toBe(13);
    expect(await ada.intent('inventory:closeContainer', {})).toEqual(OK);
    expect(await store(world, ada, bag(0), box(0))).toEqual(no('not_open'));
    world.close();
  });

  it('a full bag and a full chest swap or refuse, and lose nothing', async () => {
    const { world } = await game({ slots: 1, bagSlots: 1 });
    const ada = await world.bot('ada');
    await place(ada, 2, 1);
    const chest = chestIn(world);
    const { containers } = use(world);
    expect(containers.put(chest, 'test:gem', 25)).toBe(15);
    expect(containers.put(chest, 'test:sword')).toBe(1);
    use(world).give(idOf(ada), 'test:gem', 10);
    await open(world, ada);
    expect(await store(world, ada, box(0), bag(0))).toEqual(no('stack_full'));
    expect(await store(world, ada, bag(0), box(0))).toEqual(no('stack_full'));
    use(world).take(idOf(ada), 'test:gem', 10);
    use(world).give(idOf(ada), 'test:sword');
    expect(await store(world, ada, box(0), bag(0))).toEqual(OK);
    expect(bagOf(world, ada)).toEqual([gem(10)]);
    expect(containers.slots(chest)).toEqual([sword]);
    world.close();
  });

  it('two players use one chest at once: one gets the stack, the other an empty slot', async () => {
    const { world } = await game();
    const [ada, bob, cy] = await world.bots('ada', 'bob', 'cy');
    if (ada === undefined || bob === undefined || cy === undefined) throw new Error('no bots');
    await cy.moveTo(5, 3);
    await bob.moveTo(5, 2);
    await ada.moveTo(5, 1);
    world.server.modules.use('building').givePlot(...LOT, charOf(world, ada));
    world.server.modules.use('building').allowOnPlot(...LOT, charOf(world, bob), true);
    expect(await place(ada, 6, 2)).toEqual(OK);
    const { containers } = use(world);
    containers.put(chestIn(world), 'test:gem', 10);
    expect(await open(world, ada)).toEqual(OK);
    expect(await open(world, bob)).toEqual(OK);
    // In the same tick.
    const both = await Promise.all([store(world, ada, box(0), bag(0)), store(world, bob, box(0), bag(0))]);
    expect(both.filter((r) => r.ok)).toHaveLength(1);
    expect(both).toContainEqual(no('empty_slot'));
    expect(total(world, 'test:gem')).toBe(10);
    await world.advance({ ticks: 1 });
    for (const bot of [ada, bob]) expect(bot.self().get(ContainerWindow)?.slots).toEqual([null, null, null]);
    // What one stores the other sees. A bystander is sent nothing of it.
    const [holder, other] = both[0]?.ok ? [ada, bob] : [bob, ada];
    expect(await store(world, holder, bag(0), box(1))).toEqual(OK);
    await world.advance({ ticks: 1 });
    expect(other.self().get(ContainerWindow)?.slots).toEqual([null, gem(10), null]);
    const seen = cy.entities().flatMap((e) => [e.get(Container), e.get(ContainerWindow)]);
    expect(seen.length).toBeGreaterThan(4);
    expect(seen.filter((v) => v !== undefined && v !== null)).toEqual([]);
    world.close();
  });

  it('opens for the builder off plots, for who may build on a plot, or as the game decides', async () => {
    const { world } = await game();
    const [ada, bob] = await world.bots('ada', 'bob');
    if (ada === undefined || bob === undefined) throw new Error('no bots');
    const api = world.server.modules.use('building');
    await bob.moveTo(3, 2);
    await place(ada, 2, 2);
    expect(await open(world, bob)).toEqual(no('not_yours'));
    expect(await open(world, ada)).toEqual(OK);
    expect(await ada.intent('inventory:openContainer', { entity: 9999 })).toEqual(no('not_a_container'));
    expect(await ada.intent('inventory:openContainer', { entity: idOf(bob) })).toEqual(no('not_a_container'));
    expect(await ada.intent('building:remove', { x: 2, y: 2, floor: 0 })).toEqual(OK);

    // On a plot: its owner and who they allow, also in a chest that the last owner built and filled.
    await ada.moveTo(6, 1);
    await bob.moveTo(7, 1);
    api.givePlot(...LOT, charOf(world, ada));
    await place(ada, 7, 2);
    use(world).give(idOf(ada), 'test:gem', 5);
    expect(await open(world, bob)).toEqual(no('not_your_plot'));
    expect(await open(world, ada)).toEqual(OK);
    expect(await store(world, ada, bag(0), box(0))).toEqual(OK);
    api.givePlot(...LOT, charOf(world, bob));
    // At once for a move, and the window closes on its own.
    expect(await store(world, ada, box(0), bag(0))).toEqual(no('not_your_plot'));
    await world.advance({ ticks: 1 });
    expect(ada.self().get(ContainerWindow)).toBeNull();
    expect(await open(world, ada)).toEqual(no('not_your_plot'));
    expect(await open(world, bob)).toEqual(OK);
    // The builder may take it down, but not with bob's things in it.
    expect(await ada.intent('building:remove', { x: 7, y: 2, floor: 0 })).toEqual(no('not_empty'));
    api.givePlot(...LOT, charOf(world, ada));
    await world.advance({ ticks: 6 });
    expect(bob.self().get(ContainerWindow)).toBeNull();
    // Nobody's plot: nobody opens it until someone claims it, and then all is there.
    api.freePlot(...LOT);
    expect(await open(world, ada)).toEqual(no('not_your_plot'));
    expect(await bob.intent('building:claim', {})).toEqual(OK);
    expect(await open(world, bob)).toEqual(OK);
    expect(await store(world, bob, box(0), bag(0))).toEqual(OK);
    expect(bagOf(world, bob)[0]).toEqual(gem(5));

    // A game's own rule, with the usual answer at hand.
    const asked: unknown[] = [];
    api.setContainerRule((_instance, player, container, usual) => {
      asked.push([container, usual]);
      return player === idOf(ada) ? undefined : 'locked';
    });
    expect(await open(world, ada)).toEqual(OK);
    expect(await open(world, bob)).toEqual(no('locked'));
    const about = {
      entity: chestIn(world),
      buildable: 'test:chest',
      builder: charOf(world, ada),
      x: 7,
      y: 2,
      floor: 0,
    };
    expect(asked[0]).toEqual([about, 'not_your_plot']);
    expect(asked.at(-1)).toEqual([about, undefined]);
    world.close();
  });

  it('a guild store opens for members, and no longer for one who was kicked', async () => {
    const { world } = await game();
    const [ada, bob] = await world.bots('ada', 'bob');
    if (ada === undefined || bob === undefined) throw new Error('no bots');
    await ada.intent('guilds:create', { name: 'Iron Owls' });
    await ada.intent('guilds:invite', { name: 'bob' });
    await bob.intent('guilds:answer', { guild: '1', accept: true });
    world.server.modules.use('building').givePlot(...LOT, 'guild:1');
    await bob.moveTo(6, 1);
    await ada.moveTo(5, 1);
    expect(await place(ada, 6, 2)).toEqual(OK);
    use(world).give(idOf(ada), 'test:gem', 5);
    await open(world, ada);
    await store(world, ada, bag(0), box(0));
    expect(await open(world, bob)).toEqual(OK);
    await ada.intent('guilds:kick', { name: 'bob' });
    expect(await store(world, bob, box(0), bag(0))).toEqual(no('not_your_plot'));
    expect(total(world, 'test:gem')).toBe(5);
    world.close();
  });

  it('works in range only, and closes on walking away, leaving the map or logging out', async () => {
    const { world } = await game();
    const ada = await world.bot('ada');
    await place(ada, 3, 1);
    use(world).give(idOf(ada), 'test:gem', 5);
    expect(await open(world, ada)).toEqual(no('too_far'));
    await ada.moveTo(2, 1);
    expect(await open(world, ada)).toEqual(OK);
    await ada.moveTo(1, 1);
    await world.advance({ ticks: 6 });
    expect(ada.self().get(ContainerWindow)).toBeNull();
    // Refused also in the moment before the window closes.
    await ada.moveTo(2, 1);
    await open(world, ada);
    world.command('teleport ada 9 3');
    await world.advance({ ticks: 1 });
    expect(await store(world, ada, bag(0), box(0))).toMatchObject({ ok: false });
    expect(bagOf(world, ada)[0]).toEqual(gem(5));
    await ada.moveTo(2, 1);
    await open(world, ada);
    ada.close();
    await world.advance({ ticks: 2 });
    const back = await world.bot('ada');
    expect(back.self().get(ContainerWindow) ?? null).toBeNull();
    world.close();
  });

  it('cannot be taken down while it holds something, and is gone for good once it is', async () => {
    const { world } = await game();
    const ada = await world.bot('ada');
    await place(ada, 2, 1);
    const chest = chestIn(world);
    const { containers } = use(world);
    containers.put(chest, 'test:gem', 5);
    await open(world, ada);
    const down = () => ada.intent('building:remove', { x: 2, y: 1, floor: 0 });
    expect(await down()).toEqual(no('not_empty'));
    expect(world.server.modules.use('building').remove(idOf(ada), { x: 2, y: 1, floor: 0 })).toEqual(no('not_empty'));
    expect(await store(world, ada, box(0), bag(0))).toEqual(OK);
    // Taken down in the same tick as something is put in: whichever comes first wins.
    const [removed, put] = await Promise.all([
      down(),
      ada.intent('inventory:store', { entity: chest, from: bag(0), to: box(0) }),
    ]);
    expect(removed).toEqual(OK);
    expect(put).toEqual(no('not_a_container'));
    expect(bagOf(world, ada)[0]).toEqual(gem(5));
    await world.advance({ ticks: 1 });
    expect(ada.self().get(ContainerWindow)).toBeNull();
    expect(containers.slots(chest)).toBeUndefined();
    expect(containers.put(chest, 'test:gem', 2)).toBe(2);
    expect(containers.take(chest, 'test:gem', 1)).toBe(false);
    world.close();
  });

  it('a chest the game destroys takes its items with it, unless the game empties it first', async () => {
    const storage = new SqliteStorage({ path: ':memory:' });
    const { world, heard } = await game({ storage });
    const ada = await world.bot('ada');
    const { containers, spawnGround } = use(world);
    await place(ada, 2, 1);
    const flooded = chestIn(world);
    containers.put(flooded, 'test:gem', 12);
    await open(world, ada);
    world.server.save(true);

    // Emptied onto the ground and destroyed in one tick, with ada looking on.
    heard.length = 0;
    const stacks = containers.empty(flooded);
    expect(stacks).toEqual([gem(10), gem(2)]);
    expect(containers.empty(flooded)).toEqual([]);
    expect(heard).toEqual([
      ['inventory:itemTaken', { container: flooded, entity: null, ...gem(10) }],
      ['inventory:itemTaken', { container: flooded, entity: null, ...gem(2) }],
    ]);
    for (const s of stacks) spawnGround(inst(world), { x: 2, y: 1, floor: 0 }, s.item, s.count);
    inst(world).entities.destroy(flooded);
    expect(await ada.intent('inventory:store', { entity: flooded, from: box(0), to: bag(0) })).toMatchObject({
      ok: false,
    });
    await world.advance({ ticks: 6 });
    expect(ada.self().get(ContainerWindow)).toBeNull();
    const ground = (w: TestWorld) =>
      inst(w)
        .entities.with(GroundItem)
        .reduce((n, id) => n + (inst(w).entities.get(id, GroundItem)?.count ?? 0), 0);
    expect(ground(world)).toBe(12);
    // A crash before the save has all of it in the chest, one after it all of it on the ground.
    const before = (await game({ storage })).world;
    expect([total(before, 'test:gem'), ground(before)]).toEqual([12, 0]);
    world.server.save();
    const after = (await game({ storage })).world;
    expect([total(after, 'test:gem'), ground(after), inst(after).entities.with(Built)]).toEqual([0, 12, []]);

    // Just destroyed: the items are gone too, now and after a restart. So they are after `instance reset`.
    for (const destroy of [
      (id: EntityId) => inst(after).entities.destroy(id),
      () => expect(after.command('instance reset test:map').ok).toBe(true),
    ]) {
      const bot = await after.bot('ada');
      expect(await place(bot, 2, 2)).toEqual(OK);
      const chest = chestIn(after);
      use(after).containers.put(chest, 'test:sword', 2);
      expect(await open(after, bot)).toEqual(OK);
      after.server.save();
      destroy(chest);
      await after.advance({ ticks: 6 });
      expect(bot.self().get(ContainerWindow)).toBeNull();
      expect(total(after, 'test:sword')).toBe(0);
      after.restart();
      expect(total(after, 'test:sword')).toBe(0);
      expect(inst(after).entities.with(Built)).toEqual([]);
    }
    storage.close();
  });

  it('keeps its contents over a restart, and a crash keeps bag and chest as of the same save', async () => {
    const storage = new SqliteStorage({ path: ':memory:' });
    const { world } = await game({ storage });
    const ada = await world.bot('ada');
    await place(ada, 2, 1);
    use(world).give(idOf(ada), 'test:gem', 8);
    await open(world, ada);
    world.server.save(true);
    // Stored, not saved: a server that starts from the database has the gems in the bag only.
    expect(await store(world, ada, bag(0), box(2))).toEqual(OK);
    const crashed = await game({ storage });
    const again = await crashed.world.bot('ada');
    expect(bagOf(crashed.world, again)[0]).toEqual(gem(8));
    expect(use(crashed.world).containers.slots(chestIn(crashed.world))).toEqual([null, null, null]);
    // Stored and saved: in the chest only. Taken out again, not saved: still there.
    await open(crashed.world, again);
    expect(await store(crashed.world, again, bag(0), box(2))).toEqual(OK);
    crashed.world.server.save();
    expect(await store(crashed.world, again, box(2), bag(1))).toEqual(OK);
    const third = await game({ storage });
    const last = await third.world.bot('ada');
    expect(bagOf(third.world, last)).toEqual([null, null, null, null]);
    expect(use(third.world).containers.slots(chestIn(third.world))).toEqual([null, null, gem(8)]);
    expect(total(third.world, 'test:gem')).toBe(8);
    storage.close();
  });

  it('a chest built before the option is a container; fewer slots or no option never delete items', async () => {
    const storage = new SqliteStorage({ path: ':memory:' });
    const first = await game({ storage, slots: null });
    let ada = await first.world.bot('ada');
    await place(ada, 2, 1);
    expect(await open(first.world, ada)).toEqual(no('not_a_container'));
    first.world.server.save(true);

    const second = await game({ storage });
    ada = await second.world.bot('ada');
    const { containers } = use(second.world);
    expect(await open(second.world, ada)).toEqual(OK);
    expect(containers.put(chestIn(second.world), 'test:gem', 30)).toBe(0);
    second.world.server.save(true);

    // Down to one slot: the other two can only be emptied.
    const third = await game({ storage, slots: 1 });
    ada = await third.world.bot('ada');
    const chest = chestIn(third.world);
    use(third.world).give(idOf(ada), 'test:sword');
    expect(await open(third.world, ada)).toEqual(OK);
    await third.world.advance({ ticks: 1 });
    expect(ada.self().get(ContainerWindow)).toMatchObject({ size: 1, slots: [gem(10), gem(10), gem(10)] });
    expect(use(third.world).containers.take(chest, 'test:gem', 4)).toBe(true);
    expect(await store(third.world, ada, box(0), box(2))).toEqual(no('bad_slot'));
    expect(await store(third.world, ada, bag(0), box(1))).toEqual(no('bad_slot'));
    expect(await store(third.world, ada, box(1), bag(0))).toEqual(no('bad_slot'));
    expect(use(third.world).containers.put(chest, 'test:gem', 4)).toBe(4);
    expect(await store(third.world, ada, box(2), bag(1))).toEqual(OK);
    expect(use(third.world).containers.slots(chest)).toEqual([gem(10), gem(10)]);
    third.world.server.save(true);

    // Not a container any more: what is left comes out, then it can go.
    const fourth = await game({ storage, slots: null });
    ada = await fourth.world.bot('ada');
    expect(await ada.intent('building:remove', { x: 2, y: 1, floor: 0 })).toEqual(no('not_empty'));
    expect(await open(fourth.world, ada)).toEqual(OK);
    expect(await store(fourth.world, ada, box(0), bag(2))).toEqual(OK);
    expect(await store(fourth.world, ada, box(1), bag(3))).toEqual(OK);
    expect(total(fourth.world, 'test:gem')).toBe(26);
    expect(await ada.intent('building:remove', { x: 2, y: 1, floor: 0 })).toEqual(OK);
    storage.close();
  });

  it('a guard keeps an item out of chests, also by a swap; the editor keeps items that are in one', async () => {
    const { world } = await game();
    const ada = await world.bot('ada');
    await place(ada, 2, 1);
    use(world).give(idOf(ada), 'test:relic');
    use(world).containers.put(chestIn(world), 'test:sword');
    await open(world, ada);
    expect(await store(world, ada, bag(0), box(1))).toEqual(no('soulbound'));
    expect(await store(world, ada, box(0), bag(0))).toEqual(no('soulbound'));
    expect(world.server.modules.contentUsers('items', 'test:sword')).toEqual(['container at test:map#shared (2, 1)']);
    world.close();
  });

  it('is closed on a map that stopped saving entities', async () => {
    const { world } = await game();
    const ada = await world.bot('ada');
    await place(ada, 2, 1);
    use(world).give(idOf(ada), 'test:gem', 5);
    await open(world, ada);
    const { map } = inst(world);
    map.meta = { ...map.meta, persistence: { tiles: true, entities: false } };
    expect(await store(world, ada, bag(0), box(0))).toEqual(no('not_here'));
    expect(bagOf(world, ada)[0]).toEqual(gem(5));
    world.close();
  });

  it('random moves by three players never make or lose an item', async () => {
    const { world } = await game({ slots: 4 });
    const bots = await world.bots('ada', 'bob', 'cy');
    const api = world.server.modules.use('building');
    api.setContainerRule(() => undefined);
    await bots[1]?.moveTo(3, 2);
    await bots[2]?.moveTo(3, 1);
    expect(await place(bots[0] as Bot, 2, 2)).toEqual(OK);
    for (const bot of bots) {
      use(world).give(idOf(bot), 'test:gem', 17);
      use(world).give(idOf(bot), 'test:sword');
      expect(await open(world, bot)).toEqual(OK);
    }
    let seed = 7;
    const rand = (n: number): number => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return Math.floor((seed / 2 ** 32) * n);
    };
    const ref = () => (rand(2) === 0 ? bag(rand(5)) : box(rand(5)));
    let moved = 0;
    for (let i = 0; i < 400; i++) {
      const results = await Promise.all(bots.map((bot) => store(world, bot, ref(), ref())));
      moved += results.filter((r) => r.ok).length;
      expect([total(world, 'test:gem'), total(world, 'test:sword')]).toEqual([51, 3]);
    }
    expect(moved).toBeGreaterThan(200);
    const all = bots.flatMap((bot) => bagOf(world, bot)).concat(use(world).containers.slots(chestIn(world)) ?? []);
    for (const s of all) expect(s === null || (s.count >= 1 && s.count <= (s.item === 'test:gem' ? 10 : 1))).toBe(true);
    world.close();
  });

  it('checks the content: only an object can be a container', async () => {
    await expect(
      startGame(
        asciiGame(ROOM, {
          config: {
            modules: [
              [inventory, {}],
              [building, {}],
            ],
          },
          files: {
            'content/buildables/odd.json': {
              name: 'Odd',
              tile: { tileset: 'test:tiles', index: 1 },
              container: { slots: 2 },
            },
          },
        }),
      ),
    ).rejects.toThrow(/Only an `object` can be a `container`/);
  });
});
