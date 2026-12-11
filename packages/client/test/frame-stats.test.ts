import { describe, expect, it } from 'vitest';
import { frameStatsOf } from '../src/index.ts';

describe('frameStatsOf', () => {
  it('reports average, 95th percentile and maximum', () => {
    const times = Array.from({ length: 100 }, (_, i) => i + 1);
    expect(frameStatsOf(times)).toEqual({ frames: 100, averageMs: 50.5, p95Ms: 95, maxMs: 100 });
  });

  it('is zero with no frames', () => {
    expect(frameStatsOf([])).toEqual({ frames: 0, averageMs: 0, p95Ms: 0, maxMs: 0 });
  });
});
