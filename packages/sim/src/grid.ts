import { getTile, type MapDef, type Project, tileProperties } from '@flagstone-engine/schema';
import type { Point } from './components.ts';

const BLOCKS_MOVE = 1;
const BLOCKS_SIGHT = 2;
const EMPTY = 4;

interface FloorData {
  readonly flags: Uint8Array;
  /** Movement time multiplier per tile; null when every tile costs 1. */
  readonly cost: Float32Array | null;
}

/**
 * Static tile data of one map template, per floor: movement and sight
 * flags and movement cost. A cell with no tile on any layer is empty and
 * blocks movement (decision 0015).
 */
export class TileGrid {
  readonly width: number;
  readonly height: number;
  readonly floors: readonly number[];
  private readonly data = new Map<number, FloorData>();

  private readonly props = new Map<number, { flags: number; cost: number }>();
  private minCost: number | undefined;

  constructor(project: Project, map: MapDef) {
    this.width = map.meta.width;
    this.height = map.meta.height;
    this.floors = [...map.meta.floors];
    for (const floor of this.floors) {
      this.data.set(floor, { flags: new Uint8Array(this.width * this.height), cost: null });
      for (let y = 0; y < this.height; y++)
        for (let x = 0; x < this.width; x++)
          this.recompute(project, map, x, y, floor, (layer) => getTile(map, floor, layer, x, y));
    }
  }

  /** Recomputes one cell from its tiles, e.g. after an instance's tile override. */
  recompute(
    project: Project,
    map: MapDef,
    x: number,
    y: number,
    floor: number,
    tileOf: (layer: string) => number,
  ): void {
    const data = this.data.get(floor);
    if (data === undefined || !this.inBounds(x, y)) return;
    let f = EMPTY;
    let c = 0;
    for (const layer of map.meta.layers) {
      const gid = tileOf(layer.id);
      if (gid === 0) continue;
      let p = this.props.get(gid);
      if (p === undefined) {
        const t = tileProperties(project, map, gid);
        p = { flags: (t.blocksMove ? BLOCKS_MOVE : 0) | (t.blocksSight ? BLOCKS_SIGHT : 0), cost: t.moveCost };
        this.props.set(gid, p);
      }
      f = (f & ~EMPTY) | p.flags;
      c = Math.max(c, p.cost);
    }
    const i = y * this.width + x;
    data.flags[i] = f;
    this.minCost = undefined;
    const cost = c === 0 ? 1 : c;
    if (cost !== 1 && data.cost === null) {
      const fresh = new Float32Array(this.width * this.height).fill(1);
      this.data.set(floor, { flags: data.flags, cost: fresh });
      fresh[i] = cost;
    } else if (data.cost !== null) data.cost[i] = cost;
  }

  /** Forgets cached tile properties (after a tileset changed); recompute cells afterwards. */
  forgetTileProperties(): void {
    this.props.clear();
  }

  /** The lowest movement cost of any tile (for path heuristics); at most 1. */
  get minMoveCost(): number {
    if (this.minCost === undefined) {
      let min = 1;
      for (const { cost } of this.data.values()) if (cost !== null) for (const c of cost) if (c < min) min = c;
      this.minCost = min;
    }
    return this.minCost;
  }

  inBounds(x: number, y: number): boolean {
    return x >= 0 && y >= 0 && x < this.width && y < this.height;
  }

  hasFloor(floor: number): boolean {
    return this.data.has(floor);
  }

  private flags(x: number, y: number, floor: number): number | undefined {
    if (!this.inBounds(x, y)) return undefined;
    return this.data.get(floor)?.flags[y * this.width + x];
  }

  /** True outside the map, on a missing floor, on empty cells and on tiles flagged `blocksMove`. */
  blocksMove(x: number, y: number, floor = 0): boolean {
    const f = this.flags(x, y, floor);
    return f === undefined || (f & (BLOCKS_MOVE | EMPTY)) !== 0;
  }

  /** True outside the map, on a missing floor and on tiles flagged `blocksSight`. Empty cells do not block sight. */
  blocksSight(x: number, y: number, floor = 0): boolean {
    const f = this.flags(x, y, floor);
    return f === undefined || (f & BLOCKS_SIGHT) !== 0;
  }

  /** True if no layer has a tile at the cell. */
  isEmpty(x: number, y: number, floor = 0): boolean {
    const f = this.flags(x, y, floor);
    return f === undefined || (f & EMPTY) !== 0;
  }

  /** The time multiplier for stepping onto the tile: the highest `moveCost` of its tiles (1 if none set one). */
  moveCost(x: number, y: number, floor = 0): number {
    if (!this.inBounds(x, y)) return 1;
    return this.data.get(floor)?.cost?.[y * this.width + x] ?? 1;
  }
}

/** Grid offsets for each direction. */
export const DIRECTION_OFFSETS = {
  north: { x: 0, y: -1 },
  east: { x: 1, y: 0 },
  south: { x: 0, y: 1 },
  west: { x: -1, y: 0 },
  northeast: { x: 1, y: -1 },
  southeast: { x: 1, y: 1 },
  southwest: { x: -1, y: 1 },
  northwest: { x: -1, y: -1 },
} as const satisfies Record<string, Point>;

export const isDiagonal = (dx: number, dy: number): boolean => dx !== 0 && dy !== 0;
