import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type {} from '@flagstone-engine/inventory/shared';
import { scenario } from '@flagstone-engine/testkit';
import { expect } from 'vitest';

const starter = join(dirname(fileURLToPath(import.meta.url)), '..');

scenario(
  'a party goes down to its own warren; a player claims the south-east plot and builds on it',
  async (t) => {
    const world = await t.startGame(starter, { seed: 3 });
    const [ann, ben] = await world.bots('ann', 'ben');
    if (ann === undefined || ben === undefined) throw new Error('no bots');

    // The warren below the cave: one instance per party (here: per player, no party).
    for (const bot of [ann, ben]) {
      world.command(`teleport ${bot.name} 12 9 0 starter:cave`);
      await bot.waitFor(() => bot.mapId() === 'starter:cave', { what: 'the cave' });
      await bot.moveTo(13, 9);
      await bot.waitFor(() => bot.mapId() === 'starter:warren', { what: 'the warren' });
    }
    const keyOf = (bot: typeof ann) => world.server.world.instanceOf(bot.self().id as never)?.key;
    expect(keyOf(ann)).toMatch(/^starter:warren#player-\d+$/);
    expect(keyOf(ben)).not.toBe(keyOf(ann));
    // Each warren has its own rats.
    await world.advance({ ticks: 2 });
    expect(ann.entities().filter((e) => e.name === 'Rat').length).toBe(2);

    // Back in town: claim the plot and build a wooden floor on it.
    world.command('teleport ann 28 29 0 starter:town');
    await ann.waitFor(() => ann.mapId() === 'starter:town', { what: 'the town' });
    expect(world.command('inventory:give ann starter:plank 5').ok).toBe(true);
    expect(await ann.intent('building:claim', {})).toEqual({ ok: true });
    expect(await ann.intent('building:place', { buildable: 'starter:wood_floor', x: 30, y: 30, floor: 0 })).toEqual({
      ok: true,
    });
    const town = world.server.world.instance('starter:town' as never);
    expect(town?.tileAt(30, 30, 0, 'ground')).toBe(4);
    expect(world.server.modules.use('inventory').count(ann.self().id as never, 'starter:plank')).toBe(4);

    // Furnish it: a chest, with a potion put away in it.
    expect(await ann.intent('building:place', { buildable: 'starter:chest', x: 29, y: 29, floor: 0 })).toEqual({
      ok: true,
    });
    expect(world.command('inventory:give ann starter:potion').ok).toBe(true);
    await world.advance({ ticks: 1 });
    const chest = ann.find('Chest')?.id;
    const slot = world.server.modules
      .use('inventory')
      .slots(ann.self().id as never)
      .findIndex((s) => s?.item === 'starter:potion');
    expect(await ann.intent('inventory:openContainer', { entity: chest })).toEqual({ ok: true });
    expect(await ann.intent('inventory:store', { entity: chest, from: { bag: slot }, to: { container: 0 } })).toEqual({
      ok: true,
    });
    expect(world.server.modules.use('inventory').containers.slots(chest as never)?.[0]).toEqual({
      item: 'starter:potion',
      count: 1,
    });
  },
  60_000,
);
