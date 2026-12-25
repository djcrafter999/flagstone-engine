import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { building } from '@flagstone-engine/building';
import { Built } from '@flagstone-engine/building/shared';
import { inventory } from '@flagstone-engine/inventory';
import { ContainerWindow } from '@flagstone-engine/inventory/shared';
import type { EntityId } from '@flagstone-engine/schema';
import { SqliteStorage } from '@flagstone-engine/server';
import { Name, Position } from '@flagstone-engine/sim';
import { asciiGame, startGame } from '@flagstone-engine/testkit';
import { describe, expect, it } from 'vitest';

/**
 * 5,000 full containers on one map (issue #147): what a save costs when one
 * of them changed, what a tick costs while 20 players have one open, and how
 * long a restart takes. Medians.
 */
const SIZE = 200;
const ROOM = Array.from({ length: SIZE }, (_, y) =>
  y === 0 || y === SIZE - 1 ? '#'.repeat(SIZE) : `#${'.'.repeat(SIZE - 2)}#`,
);
const CONTAINERS = 5_000;
const SLOTS = 20;
const PLAYERS = 20;
/** As in saves.load.ts: a tenth of a 50 ms tick. */
const BUDGET_MS = 5;

const median = (xs: readonly number[]): number => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] ?? 0;
const report = (what: string, ms: number): void => void process.stderr.write(`${what}: ${ms.toFixed(2)} ms\n`);

describe('5,000 containers on a map', () => {
  it('cost a save and a tick nothing unless they are used', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'flagstone-containers-'));
    const storage = new SqliteStorage({ path: join(dir, 'game.db') });
    const world = await startGame(
      asciiGame(ROOM, {
        persistence: { tiles: true, entities: true },
        config: {
          modules: [
            [inventory, {}],
            [building, {}],
          ],
          server: { saveIntervalMs: 3_600_000 },
        },
        files: {
          'content/items/gem.json': { name: 'Gem', stackable: true },
          'content/buildables/chest.json': {
            name: 'Chest',
            object: { sprite: 'test:hero' },
            container: { slots: SLOTS },
          },
        },
      }),
      { storage },
    );
    try {
      const instance = world.instance();
      if (instance === undefined) throw new Error('no map');
      const { containers } = world.server.modules.use('inventory');
      world.server.modules.use('building').setContainerRule(() => undefined);
      const bots = await world.bots(...Array.from({ length: PLAYERS }, (_, i) => `p${i}`));
      const chests: EntityId[] = [];
      for (let n = 0; n < CONTAINERS; n++) {
        const id = instance.entities.create();
        // From the third row down, on every other row and column.
        const at = { x: 1 + 2 * (n % 99), y: 4 + 2 * Math.floor(n / 99) };
        instance.entities.set(id, Position, { ...at, floor: 0, facing: 'south' });
        instance.entities.set(id, Name, { name: 'Chest' });
        instance.entities.set(id, Built, { owner: 'char:1', buildable: 'test:chest' });
        expect(containers.put(id, 'test:gem', 99 * SLOTS)).toBe(0);
        chests.push(id);
      }
      const all = performance.now();
      world.server.save();
      report(`first save of ${CONTAINERS} containers`, performance.now() - all);

      const saves: number[] = [];
      for (let run = 0; run < 7; run++) {
        expect(containers.take(chests[2_500] as EntityId, 'test:gem', 1)).toBe(true);
        await world.advance({ ticks: 1 });
        const start = performance.now();
        world.server.save();
        saves.push(performance.now() - start);
      }
      report('save after one container changed', median(saves));
      expect(median(saves)).toBeLessThan(BUDGET_MS);

      // Every player opens one and moves a stack each tick.
      bots.forEach((bot, i) => {
        const id = bot.self().id as EntityId;
        const at = instance.entities.get(chests[i] as EntityId, Position);
        if (at === undefined) throw new Error('no chest');
        instance.entities.set(id, Position, { ...at, y: at.y - 1 });
        expect(containers.open(id, chests[i] as EntityId)).toEqual({ ok: true });
      });
      expect(instance.entities.with(ContainerWindow)).toHaveLength(PLAYERS);
      const ticks: number[] = [];
      for (let t = 0; t < 100; t++) {
        const moves = bots.map((bot, i) =>
          bot.intent('inventory:store', {
            entity: chests[i],
            from: t % 2 === 0 ? { container: 1 } : { bag: 0 },
            to: t % 2 === 0 ? { bag: 0 } : { container: 1 },
          }),
        );
        const start = performance.now();
        world.server.tick();
        ticks.push(performance.now() - start);
        for (const move of moves) expect(await move).toEqual({ ok: true });
      }
      report(`tick with ${PLAYERS} players each moving a stack`, median(ticks));
      expect(median(ticks)).toBeLessThan(25);

      const start = performance.now();
      world.restart();
      report(`restart with ${CONTAINERS} containers`, performance.now() - start);
      expect(world.instance()?.entities.with(Built)).toHaveLength(CONTAINERS);
    } finally {
      world.close();
      storage.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);
});
