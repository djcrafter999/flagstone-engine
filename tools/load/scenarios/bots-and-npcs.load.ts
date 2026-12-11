import { chat } from '@flagstone-engine/chat';
import { combat } from '@flagstone-engine/combat';
import { inventory } from '@flagstone-engine/inventory';
import { npc } from '@flagstone-engine/npc';
import { stats } from '@flagstone-engine/stats';
import { asciiGame, startGame } from '@flagstone-engine/testkit';
import { expect, test } from 'vitest';

/**
 * M4 load acceptance: 100 bots and 1,000 NPCs for 5 simulated minutes; the
 * 99th percentile tick time stays under the tick interval in every minute.
 * Bots walk, fight NPCs and chat; NPCs wander, fight back, die, drop loot
 * and respawn.
 */
const SIZE = 160;
const BOTS = 100;
const SPAWNERS = 100;
const PER_SPAWNER = 10;
const MINUTES = 5;
const TICK_RATE = 20;

// An open field with a wall around it and a few wall stubs.
const rows = Array.from({ length: SIZE }, (_, y) =>
  Array.from({ length: SIZE }, (_, x) =>
    x === 0 || y === 0 || x === SIZE - 1 || y === SIZE - 1 || (x % 23 === 11 && y % 17 < 3) ? '#' : '.',
  ).join(''),
);
// Spawners on a 10x10 grid, 10 rats each.
const spawners = Array.from({ length: SPAWNERS }, (_, i) => ({
  id: `s${i}`,
  type: 'npc_spawner',
  x: 8 + (i % 10) * 15,
  y: 8 + Math.floor(i / 10) * 15,
  props: { npc: 'test:rat', count: PER_SPAWNER, radius: 4, respawnMs: 10_000 },
}));

/** A small deterministic PRNG for the bots' choices. */
function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

test(`${BOTS} bots and ${SPAWNERS * PER_SPAWNER} NPCs for ${MINUTES} simulated minutes stay within the tick budget`, async () => {
  const world = await startGame(
    asciiGame(rows, {
      config: {
        tickRate: TICK_RATE,
        startPosition: { x: SIZE / 2, y: SIZE / 2 },
        modules: [
          [stats, {}],
          [inventory, {}],
          [combat, {}],
          [npc, {}],
          [chat, { flood: { messages: 50 } }],
        ],
        server: { lingerMs: 0 },
      },
      entities: spawners,
      files: {
        'content/sprites/rat.sprite.json': {
          image: 'hero.png',
          frameWidth: 16,
          frameHeight: 16,
          animations: { idle: { frames: [0], ms: 100 } },
        },
        'content/npcs/rat.json': {
          name: 'Rat',
          sprite: 'test:rat',
          bonus: { health: -30 },
          xp: 10,
          loot: 'test:rat',
          behaviour: { wander: 4, wanderChance: 0.3, aggroRadius: 2, leash: 8 },
        },
        'content/items/tail.json': { name: 'Tail', stackable: true },
        'content/loot_tables/rat.json': { always: [{ item: 'test:tail', chance: 0.5 }], rolls: 0 },
      },
    }),
    { seed: 3 },
  );
  try {
    const instance = world.server.world.instances.list()[0];
    if (instance === undefined) throw new Error('no instance');
    expect(world.server.modules.use('npc').list(instance)).toHaveLength(SPAWNERS * PER_SPAWNER);

    const names = Array.from({ length: BOTS }, (_, i) => `bot${String(i).padStart(3, '0')}`);
    const bots = [];
    // Bots keep few messages: thousands of retained deltas would make the test's own garbage collection the bottleneck.
    for (const name of names) bots.push(await world.bot(name, { history: 50 }));
    const rand = lcg(42);
    const pick = (n: number) => Math.floor(rand() * n);
    const quietly = (p: Promise<unknown>): void => {
      p.catch(() => {});
    };

    const windows: { minute: number; p50: number; p95: number; p99: number; max: number }[] = [];
    const ticksPerMinute = 60 * TICK_RATE;
    for (let minute = 1; minute <= MINUTES; minute++) {
      for (let second = 0; second < 60; second++) {
        // Each second, a quarter of the bots decide something new.
        for (const bot of bots) {
          if (rand() > 0.25) continue;
          const me = bot.self();
          const roll = rand();
          if (roll < 0.55) {
            const x = Math.max(1, Math.min(SIZE - 2, me.x + pick(17) - 8));
            const y = Math.max(1, Math.min(SIZE - 2, me.y + pick(17) - 8));
            quietly(bot.intent('core:moveTo', { x, y, floor: 0 }));
          } else if (roll < 0.9) {
            const rat = bot.entities().find((e) => e.name === 'Rat');
            if (rat !== undefined) {
              quietly(bot.intent('combat:target', { entity: rat.id }));
              quietly(bot.intent('core:moveTo', { x: rat.x, y: Math.max(1, rat.y - 1), floor: 0 }));
            }
          } else {
            quietly(bot.say(`hello from ${me.x},${me.y}`, rand() < 0.8 ? 'local' : 'global'));
          }
        }
        await world.advance({ seconds: 1 });
      }
      const s = world.server.tickStats();
      expect(s.count).toBe(ticksPerMinute);
      windows.push({ minute, p50: s.p50, p95: s.p95, p99: s.p99, max: s.max });
      process.stderr.write(
        `minute ${minute}: tick p50 ${s.p50} ms, p95 ${s.p95} ms, p99 ${s.p99} ms, max ${s.max} ms\n`,
      );
    }

    const budget = 1000 / TICK_RATE;
    const fights = bots.reduce((n, b) => n + b.events().filter((e) => e.name === 'combat:hit').length, 0);
    process.stderr.write(
      `budget ${budget} ms; NPCs alive ${world.server.modules.use('npc').list(instance).length}; hits seen ${fights}\n`,
    );
    expect(fights).toBeGreaterThan(0);
    for (const w of windows) expect(w.p99, `p99 tick time in minute ${w.minute}`).toBeLessThan(budget);
  } finally {
    world.close();
  }
});
