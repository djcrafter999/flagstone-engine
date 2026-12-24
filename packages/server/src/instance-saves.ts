import type { EntityId } from '@flagstone-engine/schema';
import { type MapInstance, PlayerControlled, Position, Transient, Unsaved } from '@flagstone-engine/sim';
import { captureComponents, restoreComponents } from './persistence.ts';
import type {
  InstanceRecord,
  InstanceSave,
  SavedComponent,
  SavedEntity,
  SavedTileCell,
  SavedTileOverride,
} from './storage/storage.ts';

/** Components that are not saved themselves but decide whether their entity is. */
const DECIDES: ReadonlySet<string> = new Set([PlayerControlled.id, Transient.id, Unsaved.id]);

const cellKey = (c: SavedTileCell): string => `${c.floor}:${c.x},${c.y}:${c.layer}`;

/**
 * Knows what one instance has to write in the next save (decision 0076).
 * It watches the instance's tiles and entities, so a save covers every
 * change up to the moment it runs, and gives each saved entity a key that
 * stays the same while the entity lives.
 *
 * Changes are only useful on top of a known saved state. While the storage
 * may hold something else (the map did not persist its tiles or entities
 * for a while), the next save replaces the whole part.
 */
export class InstanceSaves {
  readonly instance: MapInstance;
  /** The saved tiles are the instance's, apart from `tiles`. */
  private tilesKnown = false;
  /** The saved entities are the instance's, apart from `changed` and `removed`. */
  private entitiesKnown = false;
  /** Tile overrides changed since the last save, by cell; `tile` null: the override is gone. */
  private tiles = new Map<string, SavedTileCell & { readonly tile: number | null }>();
  private changed = new Set<EntityId>();
  /** Keys of saved entities that are gone. */
  private removed = new Set<string>();
  private readonly keys = new Map<EntityId, string>();
  private nextKey = 1;
  /** Which parts the last `next()` wrote. */
  private wrote = { tiles: false, entities: false };
  /** Saved components this server cannot use, written back unchanged. */
  private readonly kept = new Map<EntityId, Readonly<Record<string, SavedComponent>>>();

  constructor(instance: MapInstance) {
    this.instance = instance;
    // What modules made before this point is not saved yet.
    for (const t of instance.tileOverrides()) this.tiles.set(cellKey(t), t);
    for (const id of instance.entities.ids()) this.changed.add(id);
    instance.watchTiles((t) => {
      if (instance.map.meta.persistence.tiles) this.tiles.set(cellKey(t), t);
      else this.tilesKnown = false;
    });
    instance.entities.watchChanges((id, def) => {
      if (!def.persist && !DECIDES.has(def.id)) return;
      if (instance.map.meta.persistence.entities) this.changed.add(id);
      else this.entitiesKnown = false;
    });
    instance.entities.watchDestroy((id) => {
      this.changed.delete(id);
      this.kept.delete(id);
      const key = this.keys.get(id);
      if (key === undefined) return;
      this.keys.delete(id);
      if (instance.map.meta.persistence.entities) this.removed.add(key);
      else this.entitiesKnown = false;
    });
  }

  /**
   * Puts the saved tiles and entities into the new instance, if its map
   * persists them. What does not come back as it was saved (a tile the map
   * has no place for, a component of an older version) is written again
   * with the next save.
   */
  restore(record: InstanceRecord | undefined, log: (line: string) => void): void {
    const { instance } = this;
    const { persistence } = instance.map.meta;
    this.tilesKnown = persistence.tiles;
    this.entitiesKnown = persistence.entities;
    if (record === undefined) return;
    if (persistence.tiles)
      for (const t of record.tiles) {
        const key = cellKey(t);
        try {
          instance.setTile(t.x, t.y, t.floor, t.layer, t.tile);
        } catch (e) {
          log(`${instance.key}: saved tile at (${t.x}, ${t.y}) skipped: ${e instanceof Error ? e.message : String(e)}`);
        }
        if (this.tiles.get(key)?.tile === t.tile) this.tiles.delete(key);
        else this.tiles.set(key, { ...t, tile: null });
      }
    if (persistence.entities) {
      for (const e of record.entities) {
        const n = /^e(\d+)$/.exec(e.key)?.[1];
        if (n !== undefined) this.nextKey = Math.max(this.nextKey, Number(n) + 1);
      }
      for (const e of record.entities) {
        const restored = restoreComponents(e.components, instance.world.components);
        for (const line of restored.problems) log(`${instance.key} entity ${e.key}: ${line}`);
        const id = instance.entities.create();
        this.keys.set(id, e.key);
        if (Object.keys(restored.kept).length > 0) this.kept.set(id, restored.kept);
        for (const [def, value] of restored.values) instance.entities.set(id, def, value);
        const now = this.savedEntity(id);
        if (now !== null && JSON.stringify(now) === JSON.stringify(e)) this.changed.delete(id);
        else this.changed.add(id);
      }
    }
  }

  /**
   * What the next save writes, or null if nothing changed: the changes, or
   * the whole state when `whole` (the storage takes nothing else) or when
   * the saved state is not known. Nothing is forgotten until `saved()`.
   */
  next(whole: boolean): InstanceSave | null {
    const { instance } = this;
    const { persistence } = instance.map.meta;
    const save: { -readonly [K in keyof InstanceSave]: InstanceSave[K] } = {
      mapId: instance.mapId,
      instance: instance.instanceKey,
    };
    if (persistence.tiles && this.tiles.size > 0) {
      if (whole || !this.tilesKnown) save.tiles = instance.tileOverrides();
      else save.tileChanges = this.tileChanges();
    }
    if (persistence.entities) {
      const changes = this.entityChanges();
      if (changes.set.length + changes.removed.length > 0) {
        if (whole || !this.entitiesKnown) save.entities = this.allEntities();
        else save.entityChanges = changes;
      }
    }
    // An instance is saved as one: a storage that replaces whole states gets both parts, as it always did.
    if (whole && (save.tiles !== undefined || save.entities !== undefined)) {
      if (persistence.tiles) save.tiles ??= instance.tileOverrides();
      if (persistence.entities) save.entities ??= this.allEntities();
    }
    this.wrote = {
      tiles: (save.tiles ?? save.tileChanges) !== undefined,
      entities: (save.entities ?? save.entityChanges) !== undefined,
    };
    return (save.tiles ?? save.entities ?? save.tileChanges ?? save.entityChanges) ? save : null;
  }

  /** The last `next()` was written, or was null: only later changes are unsaved. Call it right after. */
  saved(): void {
    if (this.wrote.tiles) {
      this.tiles.clear();
      this.tilesKnown = true;
    }
    if (this.wrote.entities) {
      this.removed.clear();
      this.entitiesKnown = true;
    }
    // Whatever was not written is not saved (players, NPCs, effects).
    if (this.instance.map.meta.persistence.entities) this.changed.clear();
  }

  /** The instance's saved state was deleted and its tiles and saved entities are gone. */
  reset(): void {
    const { persistence } = this.instance.map.meta;
    this.tiles.clear();
    this.changed.clear();
    this.removed.clear();
    this.keys.clear();
    this.kept.clear();
    this.tilesKnown = persistence.tiles;
    this.entitiesKnown = persistence.entities;
  }

  private tileChanges(): { set: SavedTileOverride[]; removed: SavedTileCell[] } {
    const set: SavedTileOverride[] = [];
    const removed: SavedTileCell[] = [];
    for (const { floor, layer, x, y, tile } of this.tiles.values())
      if (tile === null) removed.push({ floor, layer, x, y });
      else set.push({ floor, layer, x, y, tile });
    return { set, removed };
  }

  private entityChanges(): { set: SavedEntity[]; removed: string[] } {
    const set: SavedEntity[] = [];
    const removed = [...this.removed];
    for (const id of this.changed) {
      const e = this.savedEntity(id);
      if (e !== null) set.push(e);
      else {
        // Not saved any more (it became transient, say).
        const key = this.keys.get(id);
        if (key !== undefined) removed.push(key);
      }
    }
    return { set, removed };
  }

  private allEntities(): SavedEntity[] {
    return this.instance.entities.ids().flatMap((id) => this.savedEntity(id) ?? []);
  }

  /** An entity as it is saved, under its key; null for one that is not (players, NPCs, effects). */
  private savedEntity(id: EntityId): SavedEntity | null {
    const { entities } = this.instance;
    if (entities.has(id, PlayerControlled) || entities.has(id, Transient) || entities.has(id, Unsaved)) return null;
    const pos = entities.get(id, Position);
    if (pos === undefined) return null;
    const components = captureComponents(entities, id, this.kept.get(id));
    if (Object.keys(components).length === 0) return null;
    let key = this.keys.get(id);
    if (key === undefined) {
      key = `e${this.nextKey++}`;
      this.keys.set(id, key);
    }
    return { key, x: pos.x, y: pos.y, floor: pos.floor, components };
  }
}

/** A saved record with saves written over it that the storage does not have yet. */
export function withSaves(
  record: InstanceRecord | undefined,
  saves: readonly InstanceSave[],
): InstanceRecord | undefined {
  const [first] = saves;
  if (first === undefined) return record;
  let entities = new Map(record?.entities.map((e) => [e.key, e]));
  let tiles = new Map(record?.tiles.map((t) => [cellKey(t), t]));
  for (const s of saves) {
    if (s.entities) entities = new Map(s.entities.map((e) => [e.key, e]));
    if (s.tiles) tiles = new Map(s.tiles.map((t) => [cellKey(t), t]));
    for (const key of s.entityChanges?.removed ?? []) entities.delete(key);
    for (const e of s.entityChanges?.set ?? []) entities.set(e.key, e);
    for (const t of s.tileChanges?.removed ?? []) tiles.delete(cellKey(t));
    for (const t of s.tileChanges?.set ?? []) tiles.set(cellKey(t), t);
  }
  return {
    mapId: first.mapId,
    instance: first.instance,
    savedAt: record?.savedAt ?? 0,
    entities: [...entities.values()],
    tiles: [...tiles.values()],
  };
}
