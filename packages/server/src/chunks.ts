import {
  CHUNK_SIZE,
  type ChunkKey,
  type ChunkRef,
  type MessageOf,
  type ServerMessage,
} from '@flagstone-engine/protocol';
import { canonicalJson, hashString, type MapInstance } from '@flagstone-engine/sim';

type Chunk = MessageOf<ServerMessage, 'chunk'>;

const key = (floor: number, cx: number, cy: number): string => `${floor}/${cx}/${cy}`;

/**
 * The chunks of one running map instance, with this instance's tile
 * overrides, built when first needed and rebuilt after a tile changes.
 * Tiles are global tile IDs as in map files; cells outside the map are 0.
 */
export class InstanceChunks {
  private readonly cache = new Map<string, Chunk>();
  private readonly instance: MapInstance;

  constructor(instance: MapInstance) {
    this.instance = instance;
  }

  /** Whether the chunk exists on this map. */
  has(floor: number, cx: number, cy: number): boolean {
    const { width, height, floors } = this.instance.map.meta;
    return floors.includes(floor) && cx >= 0 && cy >= 0 && cx * CHUNK_SIZE < width && cy * CHUNK_SIZE < height;
  }

  /** The chunk's data, or undefined if it is not on this map. */
  get(floor: number, cx: number, cy: number): Chunk | undefined {
    if (!this.has(floor, cx, cy)) return undefined;
    const k = key(floor, cx, cy);
    let chunk = this.cache.get(k);
    if (chunk === undefined) {
      chunk = this.build(floor, cx, cy);
      this.cache.set(k, chunk);
    }
    return chunk;
  }

  ref(floor: number, cx: number, cy: number): ChunkRef | undefined {
    const chunk = this.get(floor, cx, cy);
    return chunk === undefined ? undefined : { floor, cx, cy, hash: chunk.hash };
  }

  /** Forgets cached chunks so they are rebuilt with the instance's current tiles; returns their keys. */
  invalidate(changed: readonly { x: number; y: number; floor: number }[]): ChunkKey[] {
    const out = new Map<string, ChunkKey>();
    for (const c of changed) {
      const cx = Math.floor(c.x / CHUNK_SIZE);
      const cy = Math.floor(c.y / CHUNK_SIZE);
      const k = key(c.floor, cx, cy);
      this.cache.delete(k);
      out.set(k, { floor: c.floor, cx, cy });
    }
    return [...out.values()];
  }

  private build(floor: number, cx: number, cy: number): Chunk {
    const { width, height, layers } = this.instance.map.meta;
    const out = layers.map((layer) => {
      const tiles: number[] = [];
      for (let y = 0; y < CHUNK_SIZE; y++)
        for (let x = 0; x < CHUNK_SIZE; x++) {
          const mx = cx * CHUNK_SIZE + x;
          const my = cy * CHUNK_SIZE + y;
          tiles.push(mx < width && my < height ? this.instance.tileAt(mx, my, floor, layer.id) : 0);
        }
      return { id: layer.id, tiles };
    });
    return { t: 'chunk', floor, cx, cy, hash: hashString(canonicalJson(out)), layers: out };
  }
}

/**
 * The chunks a player at (x, y) subscribes to: those overlapping the square
 * of `radius` tiles around it, on every floor of the map (decision 0016).
 */
export function chunksInView(instance: MapInstance, pos: { x: number; y: number }, radius: number): ChunkKey[] {
  const { width, height, floors } = instance.map.meta;
  const cx1 = Math.floor(Math.max(0, pos.x - radius) / CHUNK_SIZE);
  const cy1 = Math.floor(Math.max(0, pos.y - radius) / CHUNK_SIZE);
  const cx2 = Math.floor(Math.min(width - 1, pos.x + radius) / CHUNK_SIZE);
  const cy2 = Math.floor(Math.min(height - 1, pos.y + radius) / CHUNK_SIZE);
  const out: ChunkKey[] = [];
  for (const floor of floors)
    for (let cy = cy1; cy <= cy2; cy++) for (let cx = cx1; cx <= cx2; cx++) out.push({ floor, cx, cy });
  return out;
}

export const chunkKeyString = (k: ChunkKey): string => key(k.floor, k.cx, k.cy);
