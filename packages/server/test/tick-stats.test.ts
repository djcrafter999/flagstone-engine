import { asciiGame, startGame } from '@flagstone-engine/testkit';
import { describe, expect, it } from 'vitest';
import { TickTimes } from '../src/tick-stats.ts';

describe('TickTimes', () => {
  it('reports zeros when empty', () => {
    expect(new TickTimes().stats()).toEqual({ count: 0, p50: 0, p95: 0, p99: 0, max: 0 });
  });

  it('reports nearest-rank percentiles', () => {
    const t = new TickTimes();
    for (let i = 1; i <= 100; i++) t.record(i);
    expect(t.stats()).toEqual({ count: 100, p50: 50, p95: 95, p99: 99, max: 100 });
  });

  it('keeps only the most recent samples', () => {
    const t = new TickTimes(4);
    for (const ms of [100, 100, 1, 2, 3, 4]) t.record(ms);
    expect(t.stats()).toMatchObject({ count: 4, max: 4, p50: 2 });
  });
});

describe('GameServer tick stats', () => {
  it('records every tick and answers inspect ticks', async () => {
    const world = await startGame(asciiGame(['#####', '#...#', '#####']));
    await world.advance({ ticks: 5 });
    const r = world.server.inspect(['ticks']);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.result).toMatchObject({ tickRate: world.server.world.tickRate });
    expect(world.server.tickStats().count).toBeGreaterThanOrEqual(5);
    world.close();
  });
});
