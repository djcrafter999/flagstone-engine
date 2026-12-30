import { guilds } from '@flagstone-engine/guilds';
import { inventory } from '@flagstone-engine/inventory';
import type { EntityId } from '@flagstone-engine/schema';
import { defineServer, GameServer, SqliteStorage } from '@flagstone-engine/server';
import { defineModule } from '@flagstone-engine/sim';
import { asciiGame, projectOf, startGame } from '@flagstone-engine/testkit';
import { describe, expect, it } from 'vitest';
import { building } from '../src/server.ts';
import { BuildRemoved, Built, PlaceIntent, PlotChanged, PlotHere } from '../src/shared.ts';

// Start at (1,1). A plot covers (6..8, 1..2).
const ROOM = ['############', '#..........#', '#..........#', '#..........#', '############'];
const WALL = 2; // global tile ID of the test tileset's wall (index 1)
const FILES = {
  'content/items/stone.json': { name: 'Stone', stackable: true },
  'content/items/wood.json': { name: 'Wood', stackable: true },
  'content/buildables/wall.json': {
    name: 'Stone wall',
    tile: { tileset: 'test:tiles', index: 1 },
    cost: [{ item: 'test:stone', count: 2 }],
  },
  'content/buildables/chest.json': { name: 'Chest', object: { sprite: 'test:hero' }, cost: [{ item: 'test:wood' }] },
};
const PLOT = { id: 'lot', type: 'building_plot', x: 6, y: 1, props: { width: 3, height: 2, name: 'Corner lot' } };

interface Options {
  config?: Record<string, unknown>;
  persistence?: boolean;
  guilds?: Record<string, unknown>;
}

const spec = (options: Options) =>
  asciiGame(ROOM, {
    config: {
      modules: [
        [inventory, {}],
        ...(options.guilds === undefined ? [] : [[guilds, options.guilds] as const]),
        [building, options.config ?? {}],
      ],
      server: { lingerMs: 0 },
      startPosition: { x: 1, y: 1 },
    },
    files: FILES,
    entities: [PLOT],
    ...(options.persistence === false ? {} : { persistence: { tiles: true, entities: true } }),
  });

async function game(options: Options = {}, storage?: SqliteStorage) {
  const world = await startGame(spec(options), storage === undefined ? {} : { storage });
  const inv = world.server.modules.use('inventory');
  const tile = (x: number, y: number) => world.instance()?.tileAt(x, y, 0, 'ground');
  return { world, inv, tile };
}

describe('building module', () => {
  it('builds a tile and an object for their cost, removes them with a refund, and keeps them across a restart', async () => {
    const { world, inv, tile } = await game();
    const ada = await world.bot('ada');
    const a = ada.self().id as EntityId;
    expect(await ada.intent('building:place', { buildable: 'test:wall', x: 3, y: 1, floor: 0 })).toEqual({
      ok: false,
      code: 'missing_items',
    });
    inv.give(a, 'test:stone', 5);
    inv.give(a, 'test:wood', 1);
    expect(await ada.intent('building:place', { buildable: 'test:wall', x: 3, y: 1, floor: 0 })).toEqual({ ok: true });
    expect(tile(3, 1)).toBe(WALL);
    expect(inv.count(a, 'test:stone')).toBe(3);
    expect(await ada.intent('building:place', { buildable: 'test:chest', x: 2, y: 2, floor: 0 })).toEqual({ ok: true });
    expect(inv.count(a, 'test:wood')).toBe(0);
    await world.advance({ ticks: 1 });
    const chest = ada.find('Chest');
    expect(chest).toMatchObject({ x: 2, y: 2 });
    expect(chest?.get(Built)).toEqual({ owner: expect.stringMatching(/^char:/), buildable: 'test:chest' });

    // Nothing on walls, people, map features or too far away.
    expect(await ada.intent('building:place', { buildable: 'test:wall', x: 3, y: 1, floor: 0 })).toMatchObject({
      code: 'blocked',
    });
    expect(await ada.intent('building:place', { buildable: 'test:wall', x: 1, y: 1, floor: 0 })).toMatchObject({
      code: 'blocked',
    });
    expect(await ada.intent('building:place', { buildable: 'test:wall', x: 10, y: 3, floor: 0 })).toMatchObject({
      code: 'too_far',
    });

    // Only the builder removes it.
    const bob = await world.bot('bob');
    await bob.moveTo(2, 3);
    expect(await bob.intent('building:remove', { x: 3, y: 1, floor: 0 })).toMatchObject({ code: 'nothing_yours' });

    world.restart();
    expect(tile(3, 1)).toBe(WALL);
    const again = await world.bot('ada');
    expect(again.find('Chest')).toMatchObject({ x: 2, y: 2 });
    const a2 = again.self().id as EntityId;
    expect(await again.intent('building:remove', { x: 2, y: 2, floor: 0 })).toEqual({ ok: true });
    expect(await again.intent('building:remove', { x: 3, y: 1, floor: 0 })).toEqual({ ok: true });
    expect(tile(3, 1)).toBe(1);
    const inv2 = world.server.modules.use('inventory');
    expect(inv2.count(a2, 'test:stone')).toBe(5);
    expect(inv2.count(a2, 'test:wood')).toBe(1);
    world.close();
  });

  it('a crash keeps what is built, its record, the bag and plots as of the last save', async () => {
    const storage = new SqliteStorage({ path: ':memory:' });
    /** The state a server that starts now finds, as after `kill -9`: the running one has not saved since. */
    const afterCrash = () => {
      const server = new GameServer({ project: projectOf(spec({})), storage });
      return {
        wall: server.world.instances.list()[0]?.tileAt(3, 1, 0, 'ground') === WALL,
        record: storage.kvKeys('building', 'tile:').length === 1,
        plot: server.modules.use('building').plotOwner('test:map#shared', 'lot') !== null,
      };
    };
    const { world, inv } = await game({}, storage);
    const ada = await world.bot('ada');
    inv.give(ada.self().id as EntityId, 'test:stone', 2);
    const at = { x: 3, y: 1, floor: 0 };
    expect(await ada.intent('building:place', { buildable: 'test:wall', ...at })).toEqual({ ok: true });
    expect(afterCrash()).toEqual({ wall: false, record: false, plot: false });
    world.server.save();
    expect(afterCrash()).toEqual({ wall: true, record: true, plot: false });

    // Removed, but not saved: the wall comes back, and its builder can take it down.
    expect(await ada.intent('building:remove', at)).toEqual({ ok: true });
    expect(afterCrash()).toEqual({ wall: true, record: true, plot: false });
    const second = await game({}, storage);
    const again = await second.world.bot('ada');
    expect(second.inv.count(again.self().id as EntityId, 'test:stone')).toBe(0);
    expect(await again.intent('building:remove', at)).toEqual({ ok: true });
    expect(second.inv.count(again.self().id as EntityId, 'test:stone')).toBe(2);
    await again.moveTo(6, 1);
    expect(await again.intent('building:claim', {})).toEqual({ ok: true });
    second.world.server.save();
    expect(afterCrash()).toEqual({ wall: false, record: false, plot: true });
    storage.close();
  });

  it('refuses maps that do not save what is built', async () => {
    const { world, inv } = await game({ persistence: false });
    const ada = await world.bot('ada');
    inv.give(ada.self().id as EntityId, 'test:stone', 2);
    expect(await ada.intent('building:place', { buildable: 'test:wall', x: 3, y: 1, floor: 0 })).toMatchObject({
      code: 'not_here',
    });
    world.close();
  });

  it('plots: claimed by one player, who allows others; requirePlot keeps building on plots', async () => {
    const { world, inv } = await game({ config: { requirePlot: true } });
    const [ada, bob] = await world.bots('ada', 'bob');
    if (ada === undefined || bob === undefined) throw new Error('no bots');
    for (const b of [ada, bob]) {
      inv.give(b.self().id as EntityId, 'test:stone', 10);
    }
    expect(await ada.intent('building:place', { buildable: 'test:wall', x: 3, y: 1, floor: 0 })).toMatchObject({
      code: 'needs_plot',
    });
    await ada.moveTo(7, 1);
    await world.advance({ ticks: 6 });
    expect(ada.self().get(PlotHere)).toMatchObject({ name: 'Corner lot', owner: null, canBuild: false });
    expect(await ada.intent('building:claim', {})).toEqual({ ok: true });
    await world.advance({ ticks: 6 });
    expect(ada.self().get(PlotHere)).toMatchObject({ owner: 'ada', mine: true, canBuild: true });
    expect(await ada.intent('building:place', { buildable: 'test:wall', x: 8, y: 2, floor: 0 })).toEqual({ ok: true });

    await bob.moveTo(6, 2);
    expect(await bob.intent('building:claim', {})).toMatchObject({ code: 'claimed' });
    expect(await bob.intent('building:place', { buildable: 'test:wall', x: 7, y: 2, floor: 0 })).toMatchObject({
      code: 'not_your_plot',
    });
    expect(await ada.intent('building:allow', { name: 'bob', allow: true })).toEqual({ ok: true });
    expect(await bob.intent('building:place', { buildable: 'test:wall', x: 6, y: 1, floor: 0 })).toEqual({ ok: true });
    // The plot owner may remove what others built on it; the builder may too.
    expect(await ada.intent('building:remove', { x: 6, y: 1, floor: 0 })).toEqual({ ok: true });
    expect(await ada.intent('building:allow', { name: 'bob', allow: false })).toEqual({ ok: true });
    expect(await bob.intent('building:place', { buildable: 'test:wall', x: 6, y: 1, floor: 0 })).toMatchObject({
      code: 'not_your_plot',
    });
    expect(world.command('building:plots').output).toBe('test:map#shared:lot ada');
    expect(world.server.modules.use('building').plotOwner('test:map#shared', 'lot')).toMatch(/^char:/);
    world.close();
  });

  it('guild plots: claimed for a guild, built on by its current members, managed with the plots permission', async () => {
    // Plots: 'lot' (6..8, 1..2) and 'yard' (1..2, 3).
    const YARD = { id: 'yard', type: 'building_plot', x: 1, y: 3, props: { width: 2, height: 1 } };
    const world = await startGame(
      asciiGame(ROOM, {
        config: {
          modules: [
            [inventory, {}],
            [guilds, {}],
            [building, { requirePlot: true }],
          ],
          server: { lingerMs: 0 },
          startPosition: { x: 1, y: 1 },
        },
        files: FILES,
        entities: [PLOT, YARD],
        persistence: { tiles: true, entities: true },
      }),
    );
    const inv = world.server.modules.use('inventory');
    const api = world.server.modules.use('building');
    const [ada, bob, cy] = await world.bots('ada', 'bob', 'cy');
    if (ada === undefined || bob === undefined || cy === undefined) throw new Error('no bots');
    for (const b of [ada, bob, cy]) inv.give(b.self().id as EntityId, 'test:stone', 20);
    const wall = (x: number, y: number) => ({ buildable: 'test:wall', x, y, floor: 0 });

    // Not in a guild: no guild claim.
    await cy.moveTo(4, 3);
    await bob.moveTo(3, 1);
    await ada.moveTo(7, 1);
    expect(await ada.intent('building:claim', { for: 'guild' })).toEqual({ ok: false, code: 'no_guild' });
    expect(await ada.intent('guilds:create', { name: 'Iron Owls' })).toEqual({ ok: true });
    expect(await ada.intent('guilds:invite', { name: 'bob' })).toEqual({ ok: true });
    expect(await bob.intent('guilds:answer', { guild: '1', accept: true })).toEqual({ ok: true });
    await world.advance({ ticks: 6 });
    expect(ada.self().get(PlotHere)).toMatchObject({ owner: null, canClaimForGuild: true });

    // The issue's scenario: alice claims for the guild, bob builds there.
    expect(await ada.intent('building:claim', { for: 'guild' })).toEqual({ ok: true });
    expect(api.plotOwner('test:map#shared', 'lot')).toBe('guild:1');
    await bob.moveTo(6, 2);
    await world.advance({ ticks: 6 });
    expect(bob.self().get(PlotHere)).toMatchObject({ owner: 'Iron Owls', guild: true, mine: false, canBuild: true });
    expect(await bob.intent('building:place', wall(8, 2))).toEqual({ ok: true });
    // A member below `plots` may not manage it, nor claim another for the guild; a claim of their own is separate.
    expect(await bob.intent('building:abandon', {})).toMatchObject({ code: 'not_your_plot' });
    expect(await bob.intent('building:allow', { name: 'cy', allow: true })).toMatchObject({ code: 'not_your_plot' });
    await cy.moveTo(5, 2);
    expect(await cy.intent('building:place', wall(7, 2))).toMatchObject({ code: 'not_your_plot' });
    await bob.moveTo(1, 3);
    expect(await bob.intent('building:claim', { for: 'guild' })).toMatchObject({ code: 'not_allowed' });
    // maxGuildPlots (1) is per guild and apart from maxPlots.
    expect(await ada.intent('guilds:setRank', { name: 'bob', rank: 'officer' })).toEqual({ ok: true });
    expect(await bob.intent('building:claim', { for: 'guild' })).toMatchObject({ code: 'too_many_guild_plots' });
    expect(await bob.intent('building:claim', {})).toEqual({ ok: true });
    expect(await bob.intent('building:abandon', {})).toEqual({ ok: true });
    // An officer (plots) manages the guild's plot: allows outsiders, removes what others built.
    await bob.moveTo(6, 1);
    expect(await bob.intent('building:allow', { name: 'cy', allow: true })).toEqual({ ok: true });
    expect(await cy.intent('building:place', wall(7, 2))).toEqual({ ok: true });
    expect(await bob.intent('building:remove', { x: 7, y: 2, floor: 0 })).toEqual({ ok: true });
    expect(world.command('building:plots').output).toBe('test:map#shared:lot guild Iron Owls (allowed: cy)');

    // Leaving counts at once.
    expect(await ada.intent('guilds:kick', { name: 'bob' })).toEqual({ ok: true });
    expect(await bob.intent('building:place', wall(6, 2))).toMatchObject({ code: 'not_your_plot' });

    // Disbanding frees the plot; what is built stays.
    expect(await ada.intent('guilds:disband', {})).toEqual({ ok: true });
    expect(api.plotOwner('test:map#shared', 'lot')).toBeNull();
    expect(world.instance()?.tileAt(8, 2, 0, 'ground')).toBe(WALL);
    expect(await ada.intent('building:claim', {})).toEqual({ ok: true });
    world.close();
  });

  it('a module refuses building on some tiles; nothing is paid', async () => {
    const road = defineServer(
      defineModule({ id: 'road', version: '1.0.0', dependsOn: ['building'] }),
      (ctx): Record<string, never> => {
        ctx.guard(PlaceIntent, (_instance, _entity, at) => (at.y === 2 ? 'on_the_road' : undefined));
        return {};
      },
    );
    const world = await startGame(
      asciiGame(ROOM, {
        config: {
          modules: [
            [inventory, {}],
            [building, {}],
            [road, {}],
          ],
          startPosition: { x: 1, y: 1 },
        },
        files: FILES,
        persistence: { tiles: true, entities: true },
      }),
    );
    const inv = world.server.modules.use('inventory');
    const ada = await world.bot('ada');
    const a = ada.self().id as EntityId;
    inv.give(a, 'test:stone', 4);
    const wall = (y: number) => ({ buildable: 'test:wall', x: 3, y, floor: 0 });
    expect(await ada.intent('building:place', wall(2))).toEqual({ ok: false, code: 'on_the_road' });
    expect(inv.count(a, 'test:stone')).toBe(4);
    expect(world.instance()?.tileAt(3, 2, 0, 'ground')).not.toBe(WALL);
    expect(await ada.intent('building:place', wall(1))).toEqual({ ok: true });
    expect(inv.count(a, 'test:stone')).toBe(2);
    world.close();
  });

  describe('server calls for plots', () => {
    const LOT = ['test:map#shared', 'lot'] as const;
    const wall = (x: number, y: number) => ({ buildable: 'test:wall', x, y, floor: 0 });
    /** A game with guilds and a module that keeps every plot change it hears of. */
    const estate = async (config: Record<string, unknown> = {}) => {
      const heard: unknown[] = [];
      const listener = defineServer(
        defineModule({ id: 'estate', version: '1.0.0', dependsOn: ['building'] }),
        (ctx): Record<string, never> => {
          ctx.on(PlotChanged, (_instance, data) => heard.push(data));
          return {};
        },
      );
      const world = await startGame(
        asciiGame(ROOM, {
          config: {
            modules: [
              [inventory, {}],
              [guilds, {}],
              [building, { requirePlot: true, ...config }],
              [listener, {}],
            ],
            server: { lingerMs: 0 },
            startPosition: { x: 1, y: 1 },
          },
          files: FILES,
          entities: [PLOT, { id: 'yard', type: 'building_plot', x: 1, y: 3, props: { width: 2, height: 1 } }],
          persistence: { tiles: true, entities: true },
        }),
      );
      const join = async (name: string) => {
        const bot = await world.bot(name);
        const entity = bot.self().id as EntityId;
        world.server.modules.use('inventory').give(entity, 'test:stone', 20);
        const id = `char:${world.server.players().find((p) => p.entity === entity)?.characterId}`;
        return { bot, entity, id };
      };
      return { world, heard, join, api: () => world.server.modules.use('building') };
    };

    it('hands a plot over and frees it, with the owners online, offline and after a restart', async () => {
      const { world, heard, join, api } = await estate();
      const ada = await join('ada');
      const bob = await join('bob');
      const cy = await join('cy');
      // The start tiles are a corner: bob walks out first.
      await bob.bot.moveTo(6, 2);
      await ada.bot.moveTo(7, 1);
      expect(api().plot(...LOT)).toBeNull();
      expect(api().freePlot(...LOT)).toEqual({ ok: false, code: 'not_claimed' });
      expect(await ada.bot.intent('building:claim', {})).toEqual({ ok: true });
      expect(await ada.bot.intent('building:allow', { name: 'cy', allow: true })).toEqual({ ok: true });
      expect(await ada.bot.intent('building:place', wall(8, 2))).toEqual({ ok: true });
      expect(api().plot(...LOT)).toEqual({
        instance: 'test:map#shared',
        plot: 'lot',
        owner: ada.id,
        ownerName: 'ada',
        allowed: { [cy.id]: 'cy' },
      });

      // To bob, online: the build window follows, ada and those she allowed are out, the wall stays.
      expect(api().givePlot(...LOT, bob.id)).toEqual({ ok: true });
      await world.advance({ ticks: 6 });
      expect(bob.bot.self().get(PlotHere)).toMatchObject({ owner: 'bob', mine: true, canBuild: true, allowed: [] });
      expect(ada.bot.self().get(PlotHere)).toMatchObject({ owner: 'bob', mine: false, canBuild: false });
      expect(await ada.bot.intent('building:place', wall(8, 1))).toMatchObject({ code: 'not_your_plot' });
      expect(await bob.bot.intent('building:place', wall(7, 2))).toEqual({ ok: true });
      expect(world.instance()?.tileAt(8, 2, 0, 'ground')).toBe(WALL);
      // Handing it to its owner changes nothing.
      expect(api().givePlot(...LOT, bob.id)).toEqual({ ok: true });

      // To cy, who left; then the server restarts and cy is still away.
      cy.bot.close();
      await world.advance({ ticks: 2 });
      expect(api().givePlot(...LOT, cy.id)).toEqual({ ok: true });
      expect(heard).toEqual([
        { instance: LOT[0], plot: 'lot', what: 'claimed', owner: ada.id, previous: null, character: null },
        { instance: LOT[0], plot: 'lot', what: 'allowed', owner: ada.id, previous: ada.id, character: cy.id },
        { instance: LOT[0], plot: 'lot', what: 'given', owner: bob.id, previous: ada.id, character: null },
        { instance: LOT[0], plot: 'lot', what: 'given', owner: cy.id, previous: bob.id, character: null },
      ]);
      world.restart();
      expect(api().plot(...LOT)).toMatchObject({ owner: cy.id, ownerName: 'cy' });
      // Past maxPlots (1), and onto an unclaimed plot.
      expect(api().givePlot(LOT[0], 'yard', cy.id)).toEqual({ ok: true });
      expect(
        api()
          .plots(cy.id)
          .map((p) => p.plot),
      ).toEqual(['lot', 'yard']);
      expect(api().plots(ada.id)).toEqual([]);
      expect(api().plots()).toHaveLength(2);
      expect(api().freePlot(...LOT)).toEqual({ ok: true });
      expect(api().plotOwner(...LOT)).toBeNull();
      expect(heard.at(-1)).toMatchObject({ plot: 'lot', what: 'freed', owner: null, previous: cy.id });
      const back = await join('cy');
      await back.bot.moveTo(2, 3);
      expect(await back.bot.intent('building:place', wall(1, 3))).toEqual({ ok: true });
      world.close();
    });

    it('refuses plots and owners that do not exist', async () => {
      const { world, heard, join, api } = await estate();
      const ada = await join('ada');
      for (const [instance, plot] of [
        ['test:map#shared', 'nowhere'],
        ['test:map', 'lot'],
        ['test:other#shared', 'lot'],
      ] as const)
        expect(api().givePlot(instance, plot, ada.id)).toEqual({ ok: false, code: 'no_plot' });
      // An owner is an ID: a name is refused, also a real one.
      for (const owner of ['ada', 'char:99', 'char:0' + ada.id.slice(5), 'guild:1', ''])
        expect(api().givePlot(...LOT, owner)).toEqual({ ok: false, code: 'unknown_owner' });
      expect(api().allowOnPlot(...LOT, ada.id, true)).toEqual({ ok: false, code: 'not_claimed' });
      expect(heard).toEqual([]);
      // A private copy of the map that is not running has plots too, and listeners hear of them.
      expect(api().givePlot('test:map#char:7', 'lot', ada.id)).toEqual({ ok: true });
      expect(api().plots(ada.id)).toMatchObject([{ instance: 'test:map#char:7', plot: 'lot' }]);
      expect(heard).toMatchObject([{ instance: 'test:map#char:7', plot: 'lot', what: 'given' }]);
      expect(world.command('building:unclaim test:map#char:7 lot').ok).toBe(true);
      expect(world.command('building:unclaim test:map#char:7 lot').ok).toBe(false);
      world.close();
    });

    it('allows and disallows characters who are offline', async () => {
      const { world, heard, join, api } = await estate();
      const ada = await join('ada');
      const bob = await join('bob');
      bob.bot.close();
      await world.advance({ ticks: 2 });
      expect(api().givePlot(...LOT, ada.id)).toEqual({ ok: true });
      expect(api().allowOnPlot(...LOT, 'bob', true)).toEqual({ ok: false, code: 'unknown_character' });
      expect(api().allowOnPlot(...LOT, bob.id, true)).toEqual({ ok: true });
      expect(api().allowOnPlot(...LOT, bob.id, true)).toEqual({ ok: true });
      expect(api().plot(...LOT)?.allowed).toEqual({ [bob.id]: 'bob' });
      const back = await join('bob');
      await back.bot.moveTo(6, 2);
      expect(await back.bot.intent('building:place', wall(7, 2))).toEqual({ ok: true });
      expect(api().allowOnPlot(...LOT, bob.id, false)).toEqual({ ok: true });
      expect(await back.bot.intent('building:place', wall(8, 2))).toMatchObject({ code: 'not_your_plot' });
      expect(heard.slice(1)).toMatchObject([
        { what: 'allowed', character: bob.id, owner: ada.id },
        { what: 'disallowed', character: bob.id, owner: ada.id },
      ]);

      // A deleted character comes off the list, but not onto it.
      expect(api().allowOnPlot(...LOT, bob.id, true)).toEqual({ ok: true });
      back.bot.close();
      await world.advance({ ticks: 2 });
      world.storage.deleteCharacter(Number(bob.id.slice('char:'.length)));
      expect(api().allowOnPlot(...LOT, bob.id, false)).toEqual({ ok: true });
      expect(api().allowOnPlot(...LOT, bob.id, false)).toEqual({ ok: false, code: 'unknown_character' });
      expect(api().allowOnPlot(...LOT, bob.id, true)).toEqual({ ok: false, code: 'unknown_character' });
      world.close();
    });

    it("a new character does not get a deleted one's plot", async () => {
      const { world, join, api } = await estate();
      const ada = await join('ada');
      expect(api().givePlot(...LOT, ada.id)).toEqual({ ok: true });
      ada.bot.close();
      await world.advance({ ticks: 2 });
      world.storage.deleteCharacter(Number(ada.id.slice('char:'.length)));
      const eve = await join('eve');
      expect(eve.id).not.toBe(ada.id);
      expect(api().plots(eve.id)).toEqual([]);
      await eve.bot.moveTo(6, 2);
      expect(await eve.bot.intent('building:place', wall(7, 2))).toMatchObject({ code: 'not_your_plot' });
      world.close();
    });

    it('hands a plot to a guild and back; one whose guild ends is freed', async () => {
      const { world, heard, join, api } = await estate();
      const ada = await join('ada');
      const bob = await join('bob');
      expect(await ada.bot.intent('guilds:create', { name: 'Iron Owls' })).toEqual({ ok: true });
      expect(await ada.bot.intent('guilds:invite', { name: 'bob' })).toEqual({ ok: true });
      expect(await bob.bot.intent('guilds:answer', { guild: '1', accept: true })).toEqual({ ok: true });
      await bob.bot.moveTo(6, 2);
      expect(api().givePlot(...LOT, ada.id)).toEqual({ ok: true });
      expect(await bob.bot.intent('building:place', wall(7, 2))).toMatchObject({ code: 'not_your_plot' });
      expect(api().givePlot(...LOT, 'guild:1')).toEqual({ ok: true });
      await world.advance({ ticks: 6 });
      expect(bob.bot.self().get(PlotHere)).toMatchObject({ owner: 'Iron Owls', guild: true, canBuild: true });
      expect(await bob.bot.intent('building:place', wall(7, 2))).toEqual({ ok: true });
      // Past maxGuildPlots (1).
      expect(api().givePlot(LOT[0], 'yard', 'guild:1')).toEqual({ ok: true });
      expect(api().givePlot(LOT[0], 'yard', bob.id)).toEqual({ ok: true });
      world.restart();
      expect(api().plot(...LOT)).toMatchObject({ owner: 'guild:1', ownerName: 'Iron Owls' });
      const again = await join('ada');
      expect(await again.bot.intent('guilds:disband', {})).toEqual({ ok: true });
      expect(
        api()
          .plots()
          .map((p) => p.plot),
      ).toEqual(['yard']);
      expect(heard.at(-1)).toMatchObject({ plot: 'lot', what: 'freed', owner: null, previous: 'guild:1' });
      world.close();
    });

    it('mayBuild answers for plots and rules; a rule refuses building.place too and nothing is paid', async () => {
      const { world, join, api } = await estate({ requirePlot: false });
      const ada = await join('ada');
      const bob = await join('bob');
      const inv = world.server.modules.use('inventory');
      const at = (x: number, y: number) => ({ x, y, floor: 0 });
      expect(api().mayBuild(bob.entity, at(3, 1))).toEqual({ ok: true });
      expect(api().givePlot(...LOT, ada.id)).toEqual({ ok: true });
      // Plots only: ada stands too far away to build there, but may.
      expect(api().mayBuild(ada.entity, at(8, 2))).toEqual({ ok: true });
      expect(api().mayBuild(bob.entity, at(8, 2))).toEqual({ ok: false, code: 'not_your_plot' });
      expect(api().mayBuild(9999 as EntityId, at(8, 2))).toEqual({ ok: false, code: 'not_here' });

      const asked: unknown[] = [];
      api().addRule((instance, entity, build) => {
        asked.push([instance.key, entity, build]);
        return build.y === 2 ? 'on_the_road' : undefined;
      });
      api().addRule((_instance, _entity, build) => (build.buildable === 'test:chest' ? 'no_chests' : undefined));
      expect(api().mayBuild(ada.entity, at(3, 2))).toEqual({ ok: false, code: 'on_the_road' });
      expect(asked).toEqual([['test:map#shared', ada.entity, { buildable: undefined, ...at(3, 2) }]]);
      expect(api().mayBuild(ada.entity, at(3, 1), 'test:chest')).toEqual({ ok: false, code: 'no_chests' });
      expect(api().mayBuild(ada.entity, at(3, 1), 'test:wall')).toEqual({ ok: true });
      expect(api().place(ada.entity, 'test:wall', at(3, 2))).toEqual({ ok: false, code: 'on_the_road' });
      expect(await ada.bot.intent('building:place', wall(3, 2))).toEqual({ ok: false, code: 'on_the_road' });
      expect(inv.count(ada.entity, 'test:stone')).toBe(20);
      expect(api().place(ada.entity, 'test:wall', at(3, 1))).toEqual({ ok: true });
      expect(inv.count(ada.entity, 'test:stone')).toBe(18);
      world.close();
    });
  });

  it('a built tile that the game replaces no longer counts, until the same tile is put back', async () => {
    const { world, inv, tile } = await game();
    const ada = await world.bot('ada');
    const a = ada.self().id as EntityId;
    const removed: unknown[] = [];
    world.server.world.onEvent(BuildRemoved, (_instance, e) => removed.push(e));
    inv.give(a, 'test:stone', 4);
    const at = { x: 3, y: 1, floor: 0 };
    const wall = { buildable: 'test:wall', ...at };
    expect(await ada.intent('building:place', wall)).toEqual({ ok: true });

    // Flooded and dried again: the wall is ada's as before.
    world.instance()?.setTile(3, 1, 0, 'ground', 1);
    world.instance()?.setTile(3, 1, 0, 'ground', WALL);
    expect(await ada.intent('building:remove', at)).toEqual({ ok: true });
    expect(inv.count(a, 'test:stone')).toBe(4);
    expect(removed).toHaveLength(1);

    // Flooded for good: no refund, no event, and the tile can be built on.
    expect(await ada.intent('building:place', wall)).toEqual({ ok: true });
    world.instance()?.setTile(3, 1, 0, 'ground', 1);
    expect(await ada.intent('building:remove', at)).toEqual({ ok: false, code: 'nothing_yours' });
    expect(inv.count(a, 'test:stone')).toBe(2);
    expect(removed).toHaveLength(1);
    // That attempt dropped the record, so the same tile put back now is nobody's.
    world.instance()?.setTile(3, 1, 0, 'ground', WALL);
    expect(await ada.intent('building:remove', at)).toEqual({ ok: false, code: 'nothing_yours' });
    world.instance()?.clearTile(3, 1, 0, 'ground');
    expect(await ada.intent('building:place', wall)).toEqual({ ok: true });
    expect(tile(3, 1)).toBe(WALL);
    world.close();
  });

  it('checks buildables: exactly one of tile or object', async () => {
    await expect(
      startGame(
        asciiGame(ROOM, {
          config: {
            modules: [
              [inventory, {}],
              [building, {}],
            ],
          },
          files: { 'content/buildables/odd.json': { name: 'Odd', cost: [] } },
        }),
      ),
    ).rejects.toThrow(/TW1001 error at content\/buildables\/odd.json.*Give exactly one of `tile` or `object`/);
  });
});
