import { guilds } from '@flagstone-engine/guilds';
import { inventory } from '@flagstone-engine/inventory';
import type { EntityId } from '@flagstone-engine/schema';
import { asciiGame, startGame } from '@flagstone-engine/testkit';
import { describe, expect, it } from 'vitest';
import { building } from '../src/server.ts';
import { Built, PlotHere } from '../src/shared.ts';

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

async function game(
  options: { config?: Record<string, unknown>; persistence?: boolean; guilds?: Record<string, unknown> } = {},
) {
  const world = await startGame(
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
    }),
  );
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
