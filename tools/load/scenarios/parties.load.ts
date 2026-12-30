import { chat } from '@flagstone-engine/chat';
import { combat } from '@flagstone-engine/combat';
import { instances } from '@flagstone-engine/instances';
import { inventory } from '@flagstone-engine/inventory';
import { npc } from '@flagstone-engine/npc';
import { parties } from '@flagstone-engine/parties';
import { stats } from '@flagstone-engine/stats';
import { asciiGame, startGame } from '@flagstone-engine/testkit';
import { expect, test } from 'vitest';
import { lcg } from '../src/scene.ts';

/**
 * Parties that each play in a private copy of a dungeon. The cost of a
 * tick may grow with the players and NPCs, not with parties times copies.
 */
const PARTIES = 15;
const PARTY_SIZE = 4;
/** Copies left open by players who went elsewhere (they stay `emptyLifetimeMs`). */
const EMPTY_COPIES = 13;
const SECONDS = 60;
const TICK_RATE = 20;
const SIZE = 30;

const room = Array.from({ length: SIZE }, (_, y) =>
  Array.from({ length: SIZE }, (_, x) => (x === 0 || y === 0 || x === SIZE - 1 || y === SIZE - 1 ? '#' : '.')).join(''),
);

test(`${PARTIES} parties of ${PARTY_SIZE} in private copies stay within the tick budget`, async () => {
  const world = await startGame(
    asciiGame(room, {
      config: {
        tickRate: TICK_RATE,
        startPosition: { x: 15, y: 15 },
        modules: [
          [stats, {}],
          [inventory, {}],
          [combat, {}],
          [npc, {}],
          [chat, {}],
          [parties, { maxSize: PARTY_SIZE }],
          [instances, { emptyLifetimeMs: 600_000 }],
        ],
        server: { lingerMs: 0 },
      },
      maps: {
        dungeon: {
          rows: room,
          instancePolicy: 'perParty',
          entities: Array.from({ length: 4 }, (_, i) => ({
            id: `s${i}`,
            type: 'npc_spawner',
            x: 7 + (i % 2) * 15,
            y: 7 + Math.floor(i / 2) * 15,
            props: { npc: 'test:rat', count: 5, radius: 4, respawnMs: 10_000 },
          })),
        },
      },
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
          behaviour: { wander: 4, wanderChance: 0.3, aggroRadius: 2, leash: 8 },
        },
      },
    }),
    { seed: 3 },
  );
  try {
    const bots = [];
    for (let i = 0; i < PARTIES * PARTY_SIZE; i++)
      bots.push(await world.bot(`bot${String(i).padStart(2, '0')}`, { history: 50 }));
    const enter = (name: string): void => {
      world.command(`teleport ${name} 15 15 0 test:dungeon`);
    };
    // Players on their own open copies and leave them empty.
    for (const bot of bots.slice(0, EMPTY_COPIES)) {
      enter(bot.name);
      await bot.waitFor(() => bot.mapId() === 'test:dungeon', { what: 'the dungeon' });
      world.command(`teleport ${bot.name} 15 15 0 test:map`);
      await bot.waitFor(() => bot.mapId() === 'test:map', { what: 'the start map' });
    }
    for (let p = 0; p < PARTIES; p++) {
      const [leader, ...others] = bots.slice(p * PARTY_SIZE, (p + 1) * PARTY_SIZE);
      if (leader === undefined) throw new Error('no leader');
      for (const other of others) {
        expect(await leader.intent('parties:invite', { name: other.name })).toEqual({ ok: true });
        expect(await other.intent('parties:answer', { entity: leader.self().id, accept: true })).toEqual({ ok: true });
      }
      for (const bot of [leader, ...others]) enter(bot.name);
    }
    await world.advance({ seconds: 2 });
    for (const bot of bots) expect(bot.mapId()).toBe('test:dungeon');
    const copies = world.server.world.instances.list().length;
    expect(copies).toBeGreaterThanOrEqual(PARTIES + EMPTY_COPIES);

    const rand = lcg(42);
    const quietly = (p: Promise<unknown>): void => {
      p.catch(() => {});
    };
    for (let second = 0; second < SECONDS; second++) {
      for (const bot of bots) {
        if (rand() > 0.25) continue;
        const rat = bot.entities().find((e) => e.name === 'Rat');
        if (rat === undefined) continue;
        quietly(bot.intent('combat:target', { entity: rat.id }));
        quietly(bot.intent('core:moveTo', { x: rat.x, y: Math.max(1, rat.y - 1), floor: 0 }));
      }
      await world.advance({ seconds: 1 });
    }
    const s = world.server.tickStats();
    expect(s.count).toBe(SECONDS * TICK_RATE);
    process.stderr.write(
      `${bots.length} bots, ${copies} copies: tick p50 ${s.p50} ms, p95 ${s.p95} ms, p99 ${s.p99} ms, max ${s.max} ms\n`,
    );
    expect(s.p99).toBeLessThan(1000 / TICK_RATE);
  } finally {
    world.close();
  }
});
