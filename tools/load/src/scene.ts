import { chat } from '@flagstone-engine/chat';
import { combat } from '@flagstone-engine/combat';
import { inventory } from '@flagstone-engine/inventory';
import { npc } from '@flagstone-engine/npc';
import { stats } from '@flagstone-engine/stats';
import { asciiGame, type GameFolderSpec } from '@flagstone-engine/testkit';

/** The load scene (M4, reused by the M10 WebSocket test): an open field, 100 spawners of 10 rats each. */
export const SIZE = 160;
export const SPAWNERS = 100;
export const PER_SPAWNER = 10;
export const TICK_RATE = 20;

/** A small deterministic PRNG for the bots' choices. */
export function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

/** The game: walls around the field and a few wall stubs, 1,000 rats that wander, fight back, drop loot and respawn. */
export function loadScene(): GameFolderSpec {
  const rows = Array.from({ length: SIZE }, (_, y) =>
    Array.from({ length: SIZE }, (_, x) =>
      x === 0 || y === 0 || x === SIZE - 1 || y === SIZE - 1 || (x % 23 === 11 && y % 17 < 3) ? '#' : '.',
    ).join(''),
  );
  const spawners = Array.from({ length: SPAWNERS }, (_, i) => ({
    id: `s${i}`,
    type: 'npc_spawner',
    x: 8 + (i % 10) * 15,
    y: 8 + Math.floor(i / 10) * 15,
    props: { npc: 'test:rat', count: PER_SPAWNER, radius: 4, respawnMs: 10_000 },
  }));
  return asciiGame(rows, {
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
  });
}

/** What one bot does in one second: walk, pick a fight or chat (a quarter of the bots decide each second). */
export interface BotLike {
  self(): { x: number; y: number };
  entities(): readonly { id: number; name?: string; x: number; y: number }[];
  intent(name: string, data: unknown): Promise<unknown>;
  say(text: string, channel?: string): Promise<unknown>;
}

export function actOnce(bot: BotLike, rand: () => number): void {
  if (rand() > 0.25) return;
  const pick = (n: number) => Math.floor(rand() * n);
  const quietly = (p: Promise<unknown>): void => {
    p.catch(() => {});
  };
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
