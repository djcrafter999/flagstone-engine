import type { EntityId } from '@flagstone-engine/schema';
import { Movement, Position } from './components.ts';
import type { EntityStore } from './entities.ts';

/** Side of a spatial-index bucket in tiles. */
export const INDEX_CHUNK = 16;

const tileKey = (floor: number, x: number, y: number): string => `${floor}:${x},${y}`;
const bucketKey = (floor: number, x: number, y: number): string =>
  `${floor}:${Math.floor(x / INDEX_CHUNK)},${Math.floor(y / INDEX_CHUNK)}`;

function addTo(map: Map<string, Set<EntityId>>, key: string, id: EntityId): void {
  let set = map.get(key);
  if (set === undefined) {
    set = new Set();
    map.set(key, set);
  }
  set.add(id);
}

function removeFrom(map: Map<string, Set<EntityId>>, key: string, id: EntityId): void {
  const set = map.get(key);
  if (set === undefined) return;
  set.delete(id);
  if (set.size === 0) map.delete(key);
}

/**
 * Where entities are, kept up to date from `Position` and `Movement`
 * changes: which entities stand on or have reserved a tile (a step's
 * destination), and which stand in a 16x16 area. Answers stay sorted so
 * callers iterate deterministically.
 */
export class SpatialIndex {
  private readonly claims = new Map<string, Set<EntityId>>();
  private readonly buckets = new Map<string, Set<EntityId>>();
  private readonly claimed = new Map<EntityId, string[]>();
  private readonly bucketOf = new Map<EntityId, string>();
  private readonly store: EntityStore;

  constructor(store: EntityStore) {
    this.store = store;
    const refresh = (id: EntityId): void => this.refresh(id);
    store.watch(Position, refresh);
    store.watch(Movement, refresh);
    store.watchDestroy((id) => this.forget(id));
  }

  private refresh(id: EntityId): void {
    this.forget(id);
    const pos = this.store.get(id, Position);
    if (pos === undefined) return;
    const keys = [tileKey(pos.floor, pos.x, pos.y)];
    const to = this.store.get(id, Movement)?.step?.to;
    if (to !== undefined) keys.push(tileKey(pos.floor, to.x, to.y));
    for (const k of keys) addTo(this.claims, k, id);
    this.claimed.set(id, keys);
    const bucket = bucketKey(pos.floor, pos.x, pos.y);
    addTo(this.buckets, bucket, id);
    this.bucketOf.set(id, bucket);
  }

  private forget(id: EntityId): void {
    for (const k of this.claimed.get(id) ?? []) removeFrom(this.claims, k, id);
    this.claimed.delete(id);
    const bucket = this.bucketOf.get(id);
    if (bucket !== undefined) removeFrom(this.buckets, bucket, id);
    this.bucketOf.delete(id);
  }

  /** Entities standing on, or stepping onto, the tile; ascending. */
  at(x: number, y: number, floor: number): EntityId[] {
    return [...(this.claims.get(tileKey(floor, x, y)) ?? [])].sort((a, b) => a - b);
  }

  /** Entities standing inside the rectangle (inclusive) on a floor; ascending. */
  inArea(floor: number, x1: number, y1: number, x2: number, y2: number): EntityId[] {
    const out: EntityId[] = [];
    for (let by = Math.floor(y1 / INDEX_CHUNK); by <= Math.floor(y2 / INDEX_CHUNK); by++)
      for (let bx = Math.floor(x1 / INDEX_CHUNK); bx <= Math.floor(x2 / INDEX_CHUNK); bx++) {
        const bucket = this.buckets.get(`${floor}:${bx},${by}`);
        if (bucket === undefined) continue;
        // A bucket wholly inside the rectangle needs no position checks.
        const inside =
          bx * INDEX_CHUNK >= x1 &&
          (bx + 1) * INDEX_CHUNK - 1 <= x2 &&
          by * INDEX_CHUNK >= y1 &&
          (by + 1) * INDEX_CHUNK - 1 <= y2;
        for (const id of bucket) {
          if (inside) {
            out.push(id);
            continue;
          }
          const p = this.store.get(id, Position);
          if (p !== undefined && p.x >= x1 && p.x <= x2 && p.y >= y1 && p.y <= y2) out.push(id);
        }
      }
    return out.sort((a, b) => a - b);
  }
}
