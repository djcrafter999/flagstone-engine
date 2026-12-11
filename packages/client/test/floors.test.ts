import { describe, expect, it } from 'vitest';
import { highestVisibleFloor, type TilesetInfo, tileFrameAt, tileTable } from '../src/index.ts';

describe('tileTable', () => {
  it('numbers tiles from 1 through the map tilesets in order, with tall and animated tiles', () => {
    const tilesets: TilesetInfo[] = [
      { id: 'b', count: 2, tiles: { '1': { tall: true } } },
      {
        id: 'a',
        count: 3,
        tiles: {
          '0': {
            tall: false,
            animation: [
              { tile: 0, ms: 100 },
              { tile: 2, ms: 50 },
            ],
          },
        },
      },
    ];
    const table = tileTable(tilesets, ['a', 'b']);
    expect(table).toHaveLength(6);
    expect(table[0]).toBeUndefined();
    expect(table[1]).toEqual({
      tileset: 'a',
      index: 0,
      tall: false,
      animation: [
        { tile: 0, ms: 100 },
        { tile: 2, ms: 50 },
      ],
    });
    expect(table[3]).toEqual({ tileset: 'a', index: 2, tall: false });
    expect(table[5]).toEqual({ tileset: 'b', index: 1, tall: true });
  });
});

describe('tileFrameAt', () => {
  it('loops through frames by their durations', () => {
    const anim = [
      { tile: 4, ms: 100 },
      { tile: 5, ms: 50 },
    ];
    expect([0, 99, 100, 149, 150, 260].map((t) => tileFrameAt(anim, t))).toEqual([4, 4, 5, 5, 4, 5]);
  });
});

describe('highestVisibleFloor (decision 0013 B)', () => {
  const floors = [0, 1, 2];
  it('hides every floor above while one of them has a tile over the player', () => {
    expect(highestVisibleFloor(floors, 0, true, (f) => f === 2)).toBe(0);
    expect(highestVisibleFloor(floors, 1, true, (f) => f === 2)).toBe(1);
  });
  it('shows all floors outdoors or with roof hiding off', () => {
    expect(highestVisibleFloor(floors, 0, true, () => false)).toBe(2);
    expect(highestVisibleFloor(floors, 0, false, () => true)).toBe(2);
    // The player's own floor does not count as a roof.
    expect(highestVisibleFloor(floors, 2, true, (f) => f === 2)).toBe(2);
  });
});
