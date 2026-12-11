import { chat } from '@flagstone-engine/chat';
import { combat } from '@flagstone-engine/combat';
import { inventory } from '@flagstone-engine/inventory';
import { npc } from '@flagstone-engine/npc';
import type { CodecName } from '@flagstone-engine/protocol';
import { stats } from '@flagstone-engine/stats';
import { asciiGame, startGame } from '@flagstone-engine/testkit';
import { expect, test } from 'vitest';

/**
 * Bandwidth per player in a busy scene (09-quality.md: under 10 KB/s):
 * 40 bots and 60 NPCs in one field about the size of the view, nearly
 * everyone in view of everyone, bots walking, fighting and chatting. The
 * same seeded scene runs with each codec (decision 0048 has the numbers,
 * and those of a denser crowd).
 */
const SIZE = 40;
const BOTS = 40;
const SECONDS = 30;
const SPAWNERS = 6;

function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

async function bytesPerSecond(codec: CodecName): Promise<number> {
  const rows = Array.from({ length: SIZE }, (_, y) =>
    Array.from({ length: SIZE }, (_, x) => (x === 0 || y === 0 || x === SIZE - 1 || y === SIZE - 1 ? '#' : '.')).join(
      '',
    ),
  );
  const world = await startGame(
    asciiGame(rows, {
      config: {
        tickRate: 20,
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
      entities: Array.from({ length: SPAWNERS }, (_, i) => ({
        id: `s${i}`,
        type: 'npc_spawner',
        x: 5 + (i % 5) * 7,
        y: 5 + Math.floor(i / 5) * 9,
        props: { npc: 'test:rat', count: 10, radius: 3, respawnMs: 5_000 },
      })),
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
          behaviour: { wander: 3, wanderChance: 0.3, aggroRadius: 2, leash: 6 },
        },
      },
    }),
    { seed: 5 },
  );
  try {
    const bots = [];
    for (let i = 0; i < BOTS; i++) bots.push(await world.bot(`bot${i}`, { history: 20, codec }));
    const rand = lcg(7);
    const pick = (n: number) => Math.floor(rand() * n);
    const quietly = (p: Promise<unknown>): void => {
      p.catch(() => {});
    };
    // Warm up: the first seconds carry the initial snapshot and chunks.
    await world.advance({ seconds: 2 });
    const start = bots.reduce((n, b) => n + b.bytesReceived, 0);
    for (let second = 0; second < SECONDS; second++) {
      for (const bot of bots) {
        if (rand() > 0.3) continue;
        const me = bot.self();
        const roll = rand();
        if (roll < 0.6) {
          const x = Math.max(1, Math.min(SIZE - 2, me.x + pick(9) - 4));
          const y = Math.max(1, Math.min(SIZE - 2, me.y + pick(9) - 4));
          quietly(bot.intent('core:moveTo', { x, y, floor: 0 }));
        } else if (roll < 0.95) {
          const rat = bot.entities().find((e) => e.name === 'Rat');
          if (rat !== undefined) quietly(bot.intent('combat:target', { entity: rat.id }));
        } else quietly(bot.say(`hi from ${me.x},${me.y}`, 'local'));
      }
      await world.advance({ seconds: 1 });
    }
    const total = bots.reduce((n, b) => n + b.bytesReceived, 0) - start;
    return total / BOTS / SECONDS;
  } finally {
    world.close();
  }
}

test('a player in a busy scene receives under 10 KB/s with the binary codec', async () => {
  const json = await bytesPerSecond('json');
  const bin = await bytesPerSecond('bin');
  process.stderr.write(
    `bandwidth per player: JSON ${(json / 1024).toFixed(2)} KB/s, binary ${(bin / 1024).toFixed(2)} KB/s\n`,
  );
  expect(bin).toBeLessThan(json);
  expect(bin).toBeLessThan(10 * 1024);
}, 120_000);
