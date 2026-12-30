import type { Direction } from './components.ts';
import { DIRECTION_OFFSETS } from './grid.ts';

/** A tile on a floor. */
export interface PathPoint {
  readonly x: number;
  readonly y: number;
  readonly floor: number;
}

/** The grid a path is searched on, and what a step costs. */
export interface PathOptions {
  readonly width: number;
  readonly height: number;
  readonly allowDiagonal: boolean;
  /** True if an entity may not enter the tile. Called only for in-bounds tiles. */
  readonly isBlocked: (x: number, y: number, floor: number) => boolean;
  /** Cost of stepping onto the tile (its `moveCost`). Default 1. */
  readonly cost?: (x: number, y: number, floor: number) => number;
  /** The lowest cost any tile has, to keep the heuristic admissible. Default 1. */
  readonly minCost?: number;
  /** Where stepping onto this tile moves the walker (stairs), or null. */
  readonly link?: (x: number, y: number, floor: number) => PathPoint | null;
  /** Stop after expanding this many tiles (the search budget). Default 10 000. */
  readonly maxNodes?: number;
}

/** Default search budget in expanded tiles. */
export const PATH_BUDGET = 10_000;

const ORTHOGONAL: readonly Direction[] = ['north', 'east', 'south', 'west'];
const ALL: readonly Direction[] = [...ORTHOGONAL, 'northeast', 'southeast', 'southwest', 'northwest'];

/** Min-heap of node indices ordered by (f, h, insertion order) so results are deterministic. */
class Heap {
  private readonly items: [number, number, number, number][] = [];
  private counter = 0;
  get size(): number {
    return this.items.length;
  }
  push(node: number, f: number, h: number): void {
    this.items.push([f, h, this.counter++, node]);
    let i = this.items.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (!this.less(i, p)) break;
      this.swap(i, p);
      i = p;
    }
  }
  pop(): number | undefined {
    const top = this.items[0];
    const last = this.items.pop();
    if (top === undefined || last === undefined) return undefined;
    if (this.items.length > 0) {
      this.items[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < this.items.length && this.less(l, m)) m = l;
        if (r < this.items.length && this.less(r, m)) m = r;
        if (m === i) break;
        this.swap(i, m);
        i = m;
      }
    }
    return top[3];
  }
  private less(i: number, j: number): boolean {
    const a = this.items[i];
    const b = this.items[j];
    if (a === undefined || b === undefined) return false;
    return a[0] !== b[0] ? a[0] < b[0] : a[1] !== b[1] ? a[1] < b[1] : a[2] < b[2];
  }
  private swap(i: number, j: number): void {
    const a = this.items[i];
    const b = this.items[j];
    if (a === undefined || b === undefined) return;
    this.items[i] = b;
    this.items[j] = a;
  }
}

/**
 * A* over the floors of one map. Each step costs the `cost` of the tile
 * entered; diagonal steps may not cut corners. Stepping onto a linked tile
 * (stairs) continues from the link's target, as the movement system does
 * when a step ends there. Returns the tiles to walk,
 * excluding `from` (a stairs tile is walked onto; its target is not listed),
 * or null if there is no path within the search budget.
 */
export function findPath(from: PathPoint, to: PathPoint, options: PathOptions): PathPoint[] | null {
  const { width, height, allowDiagonal, isBlocked } = options;
  const cost = options.cost ?? ((): number => 1);
  const link = options.link ?? ((): null => null);
  const minCost = options.minCost ?? 1;
  const maxNodes = options.maxNodes ?? PATH_BUDGET;
  const inBounds = (x: number, y: number): boolean => x >= 0 && y >= 0 && x < width && y < height;
  if (!inBounds(from.x, from.y) || !inBounds(to.x, to.y)) return null;
  if (from.x === to.x && from.y === to.y && from.floor === to.floor) return [];
  if (isBlocked(to.x, to.y, to.floor)) return null;

  const plane = width * height;
  const id = (p: PathPoint): number => (p.floor + 64) * plane + p.y * width + p.x;
  const point = (n: number): PathPoint => {
    const floor = Math.floor(n / plane) - 64;
    const r = n % plane;
    return { x: r % width, y: Math.floor(r / width), floor };
  };
  const heuristic = (x: number, y: number): number => {
    const dx = Math.abs(x - to.x);
    const dy = Math.abs(y - to.y);
    return (allowDiagonal ? Math.max(dx, dy) : dx + dy) * minCost;
  };
  const start = id(from);
  const goal = id(to);
  const g = new Map<number, number>([[start, 0]]);
  /** Parent node, and the tile walked onto to get here when it differs (stairs). */
  const parent = new Map<number, { from: number; walked: number }>();
  const closed = new Set<number>();
  const open = new Heap();
  open.push(start, heuristic(from.x, from.y), heuristic(from.x, from.y));
  const dirs = allowDiagonal ? ALL : ORTHOGONAL;
  const free = (x: number, y: number, floor: number): boolean => inBounds(x, y) && !isBlocked(x, y, floor);

  while (open.size > 0) {
    const node = open.pop();
    if (node === undefined) break;
    if (closed.has(node)) continue;
    if (node === goal) {
      const path: PathPoint[] = [];
      for (let n: number | undefined = node; n !== undefined && n !== start; ) {
        const p = parent.get(n);
        if (p === undefined) break;
        path.push(point(p.walked));
        n = p.from;
      }
      return path.reverse();
    }
    closed.add(node);
    if (closed.size > maxNodes) return null;
    const { x, y, floor } = point(node);
    const base = g.get(node) ?? 0;
    for (const dir of dirs) {
      const o = DIRECTION_OFFSETS[dir];
      const nx = x + o.x;
      const ny = y + o.y;
      if (!free(nx, ny, floor)) continue;
      if (o.x !== 0 && o.y !== 0 && (!free(x + o.x, y, floor) || !free(x, y + o.y, floor))) continue;
      const walked = id({ x: nx, y: ny, floor });
      // Walking onto stairs moves the walker to their target, unless the stairs are the goal.
      const target = walked === goal ? null : link(nx, ny, floor);
      if (target !== null && !free(target.x, target.y, target.floor)) continue;
      const n = target === null ? walked : id(target);
      if (closed.has(n)) continue;
      const total = base + cost(nx, ny, floor);
      if (total < (g.get(n) ?? Number.POSITIVE_INFINITY)) {
        g.set(n, total);
        parent.set(n, { from: node, walked });
        const p = target ?? { x: nx, y: ny };
        const h = heuristic(p.x, p.y);
        open.push(n, total + h, h);
      }
    }
  }
  return null;
}
