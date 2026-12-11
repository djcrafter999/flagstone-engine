import { describe, expect, it } from 'vitest';
import { findPath } from '../src/index.ts';

function grid(rows: string[]) {
  return {
    width: rows[0]?.length ?? 0,
    height: rows.length,
    isBlocked: (x: number, y: number) => rows[y]?.[x] === '#',
  };
}

describe('findPath', () => {
  it('walks around a wall with a shortest path', () => {
    const g = grid(['.....', '.###.', '.....']);
    const path = findPath({ x: 0, y: 1, floor: 0 }, { x: 4, y: 1, floor: 0 }, { ...g, allowDiagonal: false });
    expect(path).not.toBeNull();
    expect(path?.length).toBe(6);
    expect(path?.at(-1)).toEqual({ x: 4, y: 1, floor: 0 });
  });

  it('returns null when the target is walled off or blocked', () => {
    const g = grid(['..#..', '..#..']);
    expect(findPath({ x: 0, y: 0, floor: 0 }, { x: 4, y: 0, floor: 0 }, { ...g, allowDiagonal: true })).toBeNull();
    expect(findPath({ x: 0, y: 0, floor: 0 }, { x: 2, y: 0, floor: 0 }, { ...g, allowDiagonal: false })).toBeNull();
  });

  it('returns an empty path for the start tile', () => {
    expect(
      findPath(
        { x: 1, y: 1, floor: 0 },
        { x: 1, y: 1, floor: 0 },
        { ...grid(['...', '...', '...']), allowDiagonal: false },
      ),
    ).toEqual([]);
  });

  it('does not cut corners diagonally', () => {
    const g = grid(['.#', '..']);
    const path = findPath({ x: 0, y: 0, floor: 0 }, { x: 1, y: 1, floor: 0 }, { ...g, allowDiagonal: true });
    expect(path).toEqual([
      { x: 0, y: 1, floor: 0 },
      { x: 1, y: 1, floor: 0 },
    ]);
  });

  it('respects the search budget', () => {
    const g = grid(['..........']);
    expect(
      findPath({ x: 0, y: 0, floor: 0 }, { x: 9, y: 0, floor: 0 }, { ...g, allowDiagonal: false, maxNodes: 3 }),
    ).toBeNull();
  });
});
