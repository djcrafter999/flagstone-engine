import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Bot } from '@flagstone-engine/bots';
import type {} from '@flagstone-engine/combat/shared';
import type {} from '@flagstone-engine/npc/shared';
import { scenario } from '@flagstone-engine/testkit';
import { expect } from 'vitest';

const starter = join(dirname(fileURLToPath(import.meta.url)), '..');

const near = (a: { x: number; y: number }, b: { x: number; y: number }) =>
  Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) <= 1;

/** What must survive a restart: where the character is, its stats and its bag and equipment. */
function saved(bot: Bot) {
  const self = bot.self();
  return {
    map: bot.mapId(),
    at: { x: self.x, y: self.y, floor: self.floor },
    stats: self.components['stats:stats'],
    bag: self.components['inventory:bag'],
    equipment: self.components['inventory:equipment'],
  };
}

/**
 * M4 acceptance, the owner's scenario: two players log in, walk the
 * multi-floor map, take the portal, chat (each receives the other's line),
 * attack the same monster until it dies, loot drops, each picks up an item,
 * the server restarts, both log in: positions, stats/XP and inventories
 * match.
 */
scenario(
  "the owner's scenario: walk, portal, chat, fight, loot, restart",
  async (t) => {
    const world = await t.startGame(starter, { seed: 4 });
    const [alice, bob] = await world.bots('alice', 'bob');
    if (alice === undefined || bob === undefined) throw new Error('bots missing');

    // The multi-floor house: up the stairs at (7, 4) and back down.
    expect(await alice.moveTo(5, 5, 1)).toEqual({ ok: true });
    expect(alice.self().floor).toBe(1);
    expect(await alice.moveTo(12, 9, 0)).toEqual({ ok: true });
    expect(await bob.moveTo(5, 5, 1)).toEqual({ ok: true });
    expect(await bob.moveTo(12, 10, 0)).toEqual({ ok: true });

    // The portal at (28, 2) to the cave.
    for (const bot of [alice, bob]) {
      await bot.intent('core:moveTo', { x: 28, y: 2, floor: 0 });
      await bot.waitFor(() => bot.mapId() === 'starter:cave', { what: 'the cave', timeoutTicks: 1000 });
    }

    // Chat: each receives the other's line.
    expect(await alice.say('Hi Bob, the lurker is past the pool.')).toEqual({ ok: true });
    expect(await bob.say('Right behind you, Alice.')).toEqual({ ok: true });
    await world.advance({ ticks: 1 });
    expect(bob.heard()).toContainEqual({
      channel: 'local',
      from: 'alice',
      text: 'Hi Bob, the lurker is past the pool.',
    });
    expect(alice.heard()).toContainEqual({ channel: 'local', from: 'bob', text: 'Right behind you, Alice.' });

    // Both attack the Cave Lurker until it dies.
    const lurker = alice.entities().find((e) => e.name === 'Cave Lurker');
    if (lurker === undefined) throw new Error('no lurker in sight');
    const npc = world.server.modules.use('npc');
    for (const bot of [alice, bob])
      expect(await bot.intent('combat:target', { entity: lurker.id })).toEqual({ ok: true });
    for (let i = 0; i < 120 && npc.state(lurker.id as never) !== 'dead'; i++) {
      for (const [bot, dy] of [
        [alice, -1],
        [bob, 1],
      ] as const) {
        const l = bot.see(lurker.id);
        if (l !== undefined && !near(bot.self(), l)) void bot.intent('core:moveTo', { x: l.x, y: l.y + dy, floor: 0 });
      }
      await world.advance({ ms: 250 });
    }
    expect(npc.state(lurker.id as never)).toBe('dead');
    const died = alice.events().find((e) => e.name === 'combat:died');
    expect(died?.data).toMatchObject({ entity: lurker.id });
    for (const bot of [alice, bob]) {
      expect(bot.events().some((e) => e.name === 'stats:xpGained')).toBe(true);
      expect(world.server.modules.use('combat').isDead(bot.self().id as never)).toBe(false);
    }

    // Loot drops; each picks up a different item.
    await world.advance({ ticks: 2 });
    const loot = alice.entities().filter((e) => e.components['inventory:ground'] !== undefined);
    expect(loot.length).toBeGreaterThanOrEqual(2);
    for (const [bot, item] of [
      [alice, loot[0]],
      [bob, loot[1]],
    ] as const) {
      if (item === undefined) throw new Error('missing loot');
      if (!near(bot.self(), item)) expect(await bot.moveTo(item.x, item.y)).toEqual({ ok: true });
      expect(await bot.intent('inventory:pickUp', { entity: item.id })).toEqual({ ok: true });
    }
    // Walk away from the lurker's spawner: after the restart a fresh lurker is
    // back there at once, and would hit anyone in its aggro radius.
    expect(await alice.moveTo(3, 2)).toEqual({ ok: true });
    expect(await bob.moveTo(4, 2)).toEqual({ ok: true });
    await world.advance({ seconds: 5 });
    const before = { alice: saved(alice), bob: saved(bob) };
    expect([before.alice.at, before.bob.at]).toEqual([
      { x: 3, y: 2, floor: 0 },
      { x: 4, y: 2, floor: 0 },
    ]);
    for (const s of Object.values(before)) {
      expect(s.map).toBe('starter:cave');
      expect((s.stats as { xp: number } | undefined)?.xp).toBeGreaterThan(0);
      const bag = s.bag as { slots: unknown[]; currency: number } | undefined;
      expect((bag?.slots.filter((x) => x !== null).length ?? 0) + (bag?.currency ?? 0)).toBeGreaterThan(0);
    }

    // The server restarts; both log in again and find everything as it was.
    world.restart();
    const [alice2, bob2] = await world.bots('alice', 'bob');
    if (alice2 === undefined || bob2 === undefined) throw new Error('bots missing after restart');
    expect({ alice: saved(alice2), bob: saved(bob2) }).toEqual(before);
  },
  120_000,
);
