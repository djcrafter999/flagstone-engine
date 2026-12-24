import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { MapId } from '@flagstone-engine/schema';
import { SqliteStorage } from '@flagstone-engine/server';
import { type MapInstance, Name, Position } from '@flagstone-engine/sim';
import { asciiGame, startGame, type TestWorld } from '@flagstone-engine/testkit';
import { describe, expect, it } from 'vitest';

/**
 * What a save costs on maps that already hold many changed tiles and saved
 * entities (issue #117): one more change, then `server.save()`, median of 7.
 * `SAVES_REPORT=1` only prints the figures, for comparing versions.
 */

const SIZE = 200;
const ROOM = Array.from({ length: SIZE }, (_, y) =>
  (y === 0 || y === SIZE - 1 ? '#' : '.').repeat(SIZE).replace(/^.|.$/g, '#'),
);
const RUNS = 7;
/** A tenth of a 50 ms tick, on a machine that may be several times slower than ours. */
const BUDGET_MS = 5;
const reportOnly = process.env.SAVES_REPORT !== undefined;

const cell = (n: number): { x: number; y: number } => ({
  x: 1 + (n % (SIZE - 2)),
  y: 1 + Math.floor(n / (SIZE - 2)),
});

const mapName = (n: number): string => (n === 0 ? 'map' : `map${n}`);

async function withWorld(maps: number, fn: (world: TestWorld, instances: MapInstance[]) => Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), 'flagstone-saves-'));
  const storage = new SqliteStorage({ path: join(dir, 'game.db') });
  const persistence = { tiles: true, entities: true };
  const names = Array.from({ length: maps }, (_, n) => mapName(n));
  // The world never saves by itself here: each save is timed.
  const spec = asciiGame(ROOM, {
    persistence,
    maps: Object.fromEntries(names.slice(1).map((name) => [name, { rows: ROOM, persistence }])),
    config: { server: { saveIntervalMs: 3_600_000 } },
  });
  const world = await startGame(spec, { storage });
  try {
    const instances = names.map((name) => {
      const instance = world.server.world.instance(`test:${name}` as MapId);
      if (instance === undefined) throw new Error(`no instance of ${name}`);
      return instance;
    });
    await fn(world, instances);
  } finally {
    world.close();
    storage.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

function fill(instance: MapInstance, tiles: number, entities: number): void {
  for (let n = 0; n < tiles; n++) instance.setTile(cell(n).x, cell(n).y, 0, 'ground', 2);
  for (let n = 0; n < entities; n++) {
    const id = instance.entities.create();
    instance.entities.set(id, Position, { ...cell(n), floor: 0, facing: 'south' });
    instance.entities.set(id, Name, { name: `thing ${n}` });
  }
}

const median = (xs: readonly number[]): number => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] ?? 0;

/** Median time of a save after `change`, with everything before it already saved. */
async function timed(world: TestWorld, change: (run: number) => void): Promise<number> {
  await world.advance({ ticks: 1 });
  world.server.save();
  const times: number[] = [];
  for (let run = 0; run < RUNS; run++) {
    change(run);
    await world.advance({ ticks: 1 });
    const start = performance.now();
    world.server.save();
    times.push(performance.now() - start);
  }
  return median(times);
}

function report(what: string, ms: number): void {
  process.stderr.write(`${what}: ${ms.toFixed(2)} ms\n`);
  if (!reportOnly) expect(ms, what).toBeLessThan(BUDGET_MS);
}

/** Toggles one tile in the last row, which `fill` leaves alone up to 38,000 tiles. */
const oneTile = (instance: MapInstance, run: number): void =>
  instance.setTile(SIZE - 2, SIZE - 2, 0, 'ground', run % 2 === 0 ? 2 : 1);

describe('the cost of a save follows what changed, not what the map holds', () => {
  for (const [tiles, entities] of [
    [0, 0],
    [1_000, 0],
    [10_000, 0],
    [30_000, 0],
    [0, 1_000],
    [0, 5_000],
    [10_000, 5_000],
  ] as const)
    it(`one tile on a map with ${tiles} changed tiles and ${entities} saved entities`, () =>
      withWorld(1, async (world, [instance]) => {
        if (instance === undefined) throw new Error('no instance');
        fill(instance, tiles, entities);
        const ms = await timed(world, (run) => oneTile(instance, run));
        report(`${tiles} tiles, ${entities} entities, one tile changed`, ms);
      }));

  it('one entity on a map with 5,000 saved entities', () =>
    withWorld(1, async (world, [instance]) => {
      if (instance === undefined) throw new Error('no instance');
      fill(instance, 0, 5_000);
      const id = instance.entities.with(Name)[2_500];
      if (id === undefined) throw new Error('no entity');
      const ms = await timed(world, (run) => instance.entities.set(id, Name, { name: `renamed ${run}` }));
      report('5000 entities, one entity changed', ms);
    }));

  for (const [maps, tiles, changed] of [
    [1, 10_000, 1],
    [10, 1_000, 10],
    [10, 1_000, 1],
    [7, 10_000, 7],
    [7, 10_000, 1],
    [20, 10_000, 20],
    [20, 10_000, 1],
  ] as const)
    it(`${maps} map(s) with ${tiles} changed tiles each, ${changed} of them changed`, () =>
      withWorld(maps, async (world, instances) => {
        for (const instance of instances) fill(instance, tiles, 0);
        const ms = await timed(world, (run) => {
          for (const instance of instances.slice(0, changed)) oneTile(instance, run);
        });
        report(`${maps} x ${tiles} tiles, one tile changed on ${changed}`, ms);
      }));
});

describe('a save that writes many changes', () => {
  // For docs/performance.md: this cost remains, so it is printed and not limited.
  for (const changed of [1_000, 10_000])
    it(`${changed} tiles changed since the last save`, () =>
      withWorld(1, async (world, [instance]) => {
        if (instance === undefined) throw new Error('no instance');
        const ms = await timed(world, (run) => {
          for (let n = 0; n < changed; n++) instance.setTile(cell(n).x, cell(n).y, 0, 'ground', run % 2 === 0 ? 2 : 1);
        });
        process.stderr.write(`${changed} tiles changed at once: ${ms.toFixed(2)} ms\n`);
      }));
});
