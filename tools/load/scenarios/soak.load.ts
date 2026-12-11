import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import type { Bot } from '@flagstone-engine/bots';
import { Bot as BotClass, realtimeClock, webSocketTransport } from '@flagstone-engine/bots';
import { chat } from '@flagstone-engine/chat';
import { combat } from '@flagstone-engine/combat';
import { instances } from '@flagstone-engine/instances';
import { inventory } from '@flagstone-engine/inventory';
import { npc } from '@flagstone-engine/npc';
import { GameServer, SqliteStorage, startHost } from '@flagstone-engine/server';
import { stats } from '@flagstone-engine/stats';
import { asciiGame, projectOf, startGame } from '@flagstone-engine/testkit';
import { describe, expect, it } from 'vitest';
import { lcg } from '../src/scene.ts';

setFlagsFromString('--expose-gc');
const gc = runInNewContext('gc') as () => void;
const heapMb = (): number => {
  gc();
  gc();
  return process.memoryUsage().heapUsed / 2 ** 20;
};

const W = 40;
const H = 30;
const town = Array.from({ length: H }, (_, y) =>
  Array.from({ length: W }, (_, x) => (x === 0 || y === 0 || x === W - 1 || y === H - 1 ? '#' : '.')).join(''),
);
const dungeon = ['############', '#..........#', '#..........#', '#..........#', '############'];

function soakGame() {
  return asciiGame(town, {
    config: {
      startPosition: { x: 5, y: 5 },
      modules: [
        [stats, {}],
        [inventory, {}],
        [combat, {}],
        [npc, {}],
        [chat, { flood: { messages: 50 } }],
        [instances, { emptyLifetimeMs: 20_000 }],
      ],
      server: { lingerMs: 3_000 },
    },
    entities: [
      { id: 'down', type: 'portal', x: W - 3, y: H / 2, props: { to: { map: 'test:dungeon', x: 2, y: 2 } } },
      ...Array.from({ length: 5 }, (_, i) => ({
        id: `s${i}`,
        type: 'npc_spawner',
        x: 6 + i * 6,
        y: 20,
        props: { npc: 'test:rat', count: 10, radius: 3, respawnMs: 5_000 },
      })),
    ],
    maps: {
      dungeon: {
        rows: dungeon,
        instancePolicy: 'perPlayer',
        entities: [{ id: 'up', type: 'portal', x: 10, y: 2, props: { to: { map: 'test:map', x: 5, y: 5 } } }],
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
        loot: 'test:rat',
        behaviour: { wander: 3, wanderChance: 0.3, aggroRadius: 2, leash: 6 },
      },
      'content/items/tail.json': { name: 'Tail', stackable: true },
      'content/loot_tables/rat.json': { always: [{ item: 'test:tail', chance: 0.5 }], rolls: 0 },
    },
  });
}

const MINUTES = Number(process.env.SOAK_MINUTES ?? '60');
const POOL = 60;
const ONLINE = 30;

describe('soak (M10)', () => {
  it(`an hour of simulated play with players coming and going does not grow the heap`, async () => {
    const world = await startGame(soakGame(), { seed: 9 });
    try {
      const names = Array.from({ length: POOL }, (_, i) => `p${i}`);
      const online = new Map<string, Bot>();
      for (const name of names.slice(0, ONLINE)) online.set(name, await world.bot(name, { history: 20 }));
      const rand = lcg(11);
      const pick = <T>(list: readonly T[]): T | undefined => list[Math.floor(rand() * list.length)];
      const quietly = (p: Promise<unknown>): void => {
        p.catch(() => {});
      };
      const samples: number[] = [];
      for (let minute = 1; minute <= MINUTES; minute++) {
        // A sixth of the players leave and as many others come back (new connections, saved characters).
        for (let i = 0; i < 5; i++) {
          const leaving = pick([...online.keys()]);
          if (leaving === undefined) continue;
          online.get(leaving)?.close();
          online.delete(leaving);
        }
        for (const name of names) {
          if (online.size >= ONLINE) break;
          if (online.has(name) || rand() < 0.5) continue;
          const bot = await world.bot(name, { history: 20 }).catch(() => undefined);
          if (bot !== undefined) online.set(name, bot);
        }
        for (let second = 0; second < 60; second++) {
          for (const bot of online.values()) {
            if (rand() > 0.3 || bot.mirror.self === null) continue;
            const me = bot.self();
            const inDungeon = bot.mapId() === 'test:dungeon';
            const roll = rand();
            if (inDungeon) {
              quietly(
                bot.intent(
                  'core:moveTo',
                  roll < 0.3
                    ? { x: 10, y: 2, floor: 0 }
                    : { x: 1 + Math.floor(rand() * 10), y: 1 + Math.floor(rand() * 3), floor: 0 },
                ),
              );
            } else if (roll < 0.05) quietly(bot.intent('core:moveTo', { x: W - 3, y: H / 2, floor: 0 }));
            else if (roll < 0.6) {
              const x = Math.max(1, Math.min(W - 2, me.x + Math.floor(rand() * 9) - 4));
              const y = Math.max(1, Math.min(H - 2, me.y + Math.floor(rand() * 9) - 4));
              quietly(bot.intent('core:moveTo', { x, y, floor: 0 }));
            } else if (roll < 0.9) {
              const rat = bot.entities().find((e) => e.name === 'Rat');
              if (rat !== undefined) quietly(bot.intent('combat:target', { entity: rat.id }));
            } else quietly(bot.say(`minute ${minute}`, 'local'));
          }
          await world.advance({ seconds: 1 });
        }
        samples.push(heapMb());
        if (minute % 10 === 0)
          process.stderr.write(
            `minute ${minute}: heap ${samples.at(-1)?.toFixed(1)} MB, instances ${world.server.world.instances.list().length}, players ${world.server.players().length}\n`,
          );
      }
      // After warming up, the heap must not keep growing: compare the first and last stretch of minutes.
      const avg = (xs: number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;
      const warm = Math.min(10, Math.floor(MINUTES / 3));
      const early = avg(samples.slice(warm, warm + 5));
      const late = avg(samples.slice(-5));
      process.stderr.write(`heap after warm-up ${early.toFixed(1)} MB, at the end ${late.toFixed(1)} MB\n`);
      expect(late - early, 'heap growth after warm-up (MB)').toBeLessThan(8);
      // Private instances are released after their players leave; NPCs respawn rather than pile up.
      expect(world.server.world.instances.list().length).toBeLessThanOrEqual(2 + ONLINE);
      expect(world.server.players().length).toBeLessThanOrEqual(POOL);
    } finally {
      world.close();
    }
  });

  it('a thousand WebSocket connections that come and go leave no sessions behind', async () => {
    const storage = new SqliteStorage({ path: ':memory:' });
    const server = new GameServer({ project: projectOf(soakGame()), storage });
    const host = await startHost({ server, gameDir: '.', port: 0, mode: 'production' });
    try {
      const account = storage.createAccount({ username: 'churn', credential: 'x', role: 'player', now: Date.now() });
      if (account === 'name_taken') throw new Error('exists');
      const ws = `${host.url.replace('http', 'ws')}/ws`;
      const health = async () =>
        (await (await fetch(`${host.url}/health`)).json()) as { connections: number; players: number };
      let before = 0;
      for (let i = 0; i < 1000; i++) {
        if (i === 100) before = heapMb();
        const transport = await webSocketTransport(ws, i % 2 === 0 ? 'bin' : 'json');
        if (i % 10 === 0) {
          // Every tenth plays a character for a moment; the others leave during the handshake.
          const bot = await BotClass.join(transport, {
            name: 'churn',
            gameId: server.config.id,
            token: server.accounts.issueToken(account.id),
            clock: realtimeClock(server.world.tickRate),
          });
          bot.close();
        } else transport.close();
      }
      await expect.poll(async () => (await health()).connections, { timeout: 10_000 }).toBe(0);
      await expect.poll(async () => (await health()).players, { timeout: 10_000 }).toBe(0);
      const growth = heapMb() - before;
      process.stderr.write(`heap growth over 900 connections: ${growth.toFixed(1)} MB\n`);
      expect(growth).toBeLessThan(10);
    } finally {
      await host.close();
      storage.close();
    }
  }, 300_000);
});
