import type { Point } from './components.ts';

/**
 * The tiles a straight line from `from` to `to` passes through, excluding
 * both ends (Bresenham). Symmetric: the reverse line visits the same tiles,
 * so sight between two tiles does not depend on who looks.
 */
export function lineBetween(from: Point, to: Point): Point[] {
  // Always walk from the lexicographically smaller end so both directions agree.
  const swap = from.x > to.x || (from.x === to.x && from.y > to.y);
  const a = swap ? to : from;
  const b = swap ? from : to;
  const out: Point[] = [];
  const dx = Math.abs(b.x - a.x);
  const dy = -Math.abs(b.y - a.y);
  const sx = a.x < b.x ? 1 : -1;
  const sy = a.y < b.y ? 1 : -1;
  let err = dx + dy;
  let x = a.x;
  let y = a.y;
  for (;;) {
    if (x === b.x && y === b.y) break;
    const e2 = 2 * err;
    if (e2 >= dy) {
      err += dy;
      x += sx;
    }
    if (e2 <= dx) {
      err += dx;
      y += sy;
    }
    if (x === b.x && y === b.y) break;
    out.push({ x, y });
  }
  return out;
}

/** True if no tile strictly between the two ends blocks sight. */
export function hasLineOfSight(from: Point, to: Point, blocksSight: (x: number, y: number) => boolean): boolean {
  return lineBetween(from, to).every((p) => !blocksSight(p.x, p.y));
}
