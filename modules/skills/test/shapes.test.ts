import { describe, expect, it } from 'vitest';
import { circleTiles, coneTiles, directionTo, lineTiles, shapeTiles } from '../src/shared.ts';

const set = (tiles: { x: number; y: number }[]) => tiles.map((t) => `${t.x},${t.y}`).sort();

describe('shapes', () => {
  it('picks the nearest of eight directions', () => {
    expect(directionTo({ x: 0, y: 0 }, { x: 5, y: 1 })).toEqual({ dx: 1, dy: 0 });
    expect(directionTo({ x: 0, y: 0 }, { x: 3, y: 2 })).toEqual({ dx: 1, dy: 1 });
    expect(directionTo({ x: 0, y: 0 }, { x: -1, y: -4 })).toEqual({ dx: 0, dy: -1 });
    expect(directionTo({ x: 2, y: 2 }, { x: 2, y: 2 })).toEqual({ dx: 0, dy: 1 });
  });

  it('draws circles, lines and cones exactly', () => {
    expect(circleTiles({ x: 0, y: 0 }, 1)).toHaveLength(9);
    const r2 = circleTiles({ x: 0, y: 0 }, 2);
    expect(r2).toHaveLength(21);
    expect(set(r2)).not.toContain('2,2');
    expect(set(r2)).toContain('2,1');
    expect(lineTiles({ x: 1, y: 1 }, { dx: 1, dy: 0 }, 3)).toEqual([
      { x: 2, y: 1 },
      { x: 3, y: 1 },
      { x: 4, y: 1 },
    ]);
    expect(set(coneTiles({ x: 0, y: 0 }, { dx: 0, dy: 1 }, 2))).toEqual(
      set([
        { x: -1, y: 1 },
        { x: 0, y: 1 },
        { x: 1, y: 1 },
        { x: -2, y: 2 },
        { x: -1, y: 2 },
        { x: 0, y: 2 },
        { x: 1, y: 2 },
        { x: 2, y: 2 },
      ]),
    );
    expect(coneTiles({ x: 0, y: 0 }, { dx: 1, dy: -1 }, 2)).toHaveLength(8);
    expect(shapeTiles({ type: 'line', length: 2 }, { x: 0, y: 0 }, { x: 0, y: -9 })).toEqual([
      { x: 0, y: -1 },
      { x: 0, y: -2 },
    ]);
    expect(shapeTiles({ type: 'single' }, { x: 0, y: 0 }, { x: 4, y: 4 })).toEqual([{ x: 4, y: 4 }]);
  });
});
