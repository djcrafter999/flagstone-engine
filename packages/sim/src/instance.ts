import { type EntityId, getTile, type MapDef, type MapId, type PlacedEntity } from '@flagstone-engine/schema';
import { z } from 'zod';
import { Blocker, type FloorPoint, Movement, Position, Transient } from './components.ts';
import { type EntityPresence, EntityStore, type StoreChanges } from './entities.ts';
import { defineEvent, type EmittedEvent, EventBus } from './events.ts';
import { TileGrid } from './grid.ts';
import type { IntentOutcome, QueuedIntent } from './intents.ts';
import { hasLineOfSight } from './los.ts';
import type { Rng } from './rng.ts';
import { Scheduler } from './scheduler.ts';
import { SpatialIndex } from './spatial.ts';
import type { World } from './world.ts';

/** What one map instance produced in one tick. */
export interface InstanceTickResult {
  readonly instance: MapInstance;
  readonly outcomes: readonly IntentOutcome[];
  readonly events: readonly EmittedEvent[];
  readonly changes: StoreChanges;
}

/** Where a portal sends an entity. */
export interface TransferTarget {
  readonly map: MapId;
  readonly x: number;
  readonly y: number;
  readonly floor: number;
  /** @internal The copy of the map a caller already got from the map's policy, so that it is not asked twice. */
  readonly instance?: MapInstance;
}

/** A request, made during a tick, to move an entity to another map after the tick. */
export interface TransferRequest {
  readonly entity: EntityId;
  readonly to: TransferTarget;
}

/** A tile changed in one instance (`MapInstance.setTile`). */
export const TileChangedEvent = defineEvent({
  name: 'core:tileChanged',
  schema: z.strictObject({ x: z.number(), y: z.number(), floor: z.number(), layer: z.string(), tile: z.number() }),
  broadcast: true,
});

/** A tile override that was set, or removed (`tile` null) (`MapInstance.watchTiles`). */
export interface TileOverrideChange {
  readonly x: number;
  readonly y: number;
  readonly floor: number;
  readonly layer: string;
  readonly tile: number | null;
}

const featureKey = (x: number, y: number, floor: number): string => `${floor}:${x},${y}`;

/**
 * A running copy of a map template: `(mapId, instanceKey)` with its live
 * entities, its own tile grid (with tile overrides), a spatial index and
 * the template's placed stairs, portals and triggers.
 */
export class MapInstance {
  readonly key: string;
  readonly entities: EntityStore;
  readonly events = new EventBus((name, data) => this.world.dispatchEvent(this, name, data));
  readonly grid: TileGrid;
  readonly index: SpatialIndex;
  readonly world: World;
  readonly map: MapDef;
  readonly instanceKey: string;
  /** Callbacks after or every N ms; run after the systems each tick. */
  readonly scheduler: Scheduler;
  private queue: QueuedIntent[] = [];
  private transfers: TransferRequest[] = [];
  private readonly features = new Map<string, PlacedEntity[]>();
  /** Tile overrides of this instance: `floor:x,y:layer` -> tile ID. */
  private readonly overrides = new Map<string, number>();
  private readonly tileWatchers: ((change: TileOverrideChange) => void)[] = [];

  constructor(world: World, map: MapDef, instanceKey: string, presence?: EntityPresence) {
    this.world = world;
    this.map = map;
    this.instanceKey = instanceKey;
    this.key = instanceKeyOf(map.id, instanceKey);
    this.entities = new EntityStore(() => world.allocateEntityId(), presence);
    this.index = new SpatialIndex(this.entities);
    this.grid = new TileGrid(world.project, map);
    this.scheduler = new Scheduler(
      () => world.tick,
      (ms) => world.ticksFor(ms),
    );
    this.refreshFeatures();
  }

  /** Indexes the template's placed stairs, portals and triggers again (after they changed). */
  refreshFeatures(): void {
    this.features.clear();
    for (const e of this.map.entities) {
      if (e.type !== 'stairs' && e.type !== 'portal' && e.type !== 'trigger') continue;
      const k = featureKey(e.x, e.y, e.floor);
      this.features.set(k, [...(this.features.get(k) ?? []), e]);
    }
  }

  /**
   * The template's tiles changed at these cells (a live edit or a hot
   * reload). Cells this instance overrides keep their override; the rest
   * are recomputed and reported as tile changes. Entities that can no
   * longer stand where they are are moved (see `evictFromBlocked`).
   */
  templateChanged(cells: readonly { x: number; y: number; floor: number; layer: string }[]): void {
    const touched = new Map<string, { x: number; y: number; floor: number }>();
    for (const c of cells) {
      if (!this.grid.inBounds(c.x, c.y) || !this.grid.hasFloor(c.floor)) continue;
      if (this.overrides.has(`${c.floor}:${c.x},${c.y}:${c.layer}`)) continue;
      touched.set(`${c.floor}:${c.x},${c.y}`, c);
      this.events.emit(TileChangedEvent, {
        x: c.x,
        y: c.y,
        floor: c.floor,
        layer: c.layer,
        tile: getTile(this.map, c.floor, c.layer, c.x, c.y),
      });
    }
    for (const c of touched.values())
      this.grid.recompute(this.world.project, this.map, c.x, c.y, c.floor, (l) => this.tileAt(c.x, c.y, c.floor, l));
    this.evictFromBlocked([...touched.values()]);
  }

  /** Tile properties changed (a tileset was edited): recomputes every cell's flags and moves entities off new walls. */
  tilePropertiesChanged(): void {
    this.grid.forgetTileProperties();
    const cells: FloorPoint[] = [];
    for (const floor of this.grid.floors)
      for (let y = 0; y < this.grid.height; y++)
        for (let x = 0; x < this.grid.width; x++) {
          this.grid.recompute(this.world.project, this.map, x, y, floor, (l) => this.tileAt(x, y, floor, l));
          cells.push({ x, y, floor });
        }
    this.evictFromBlocked(cells);
  }

  /**
   * Moves entities that block movement or are walkers (they have a
   * `Movement`) off these cells if a tile there now blocks movement, to
   * the nearest free tile (06-editor.md, live mode safety). Their path is
   * cleared. Returns the entities moved.
   */
  evictFromBlocked(cells: readonly FloorPoint[]): EntityId[] {
    const moved: EntityId[] = [];
    for (const c of cells) {
      if (!this.grid.blocksMove(c.x, c.y, c.floor)) continue;
      for (const id of [...this.index.at(c.x, c.y, c.floor)]) {
        const pos = this.entities.get(id, Position);
        if (pos === undefined || pos.x !== c.x || pos.y !== c.y || pos.floor !== c.floor) continue;
        if (this.entities.get(id, Movement) === undefined && this.entities.get(id, Blocker)?.movement !== true)
          continue;
        const to = this.findFreeTile(c);
        if (to === null) continue;
        this.entities.set(id, Position, { ...pos, ...to });
        const mov = this.entities.get(id, Movement);
        if (mov !== undefined) this.entities.set(id, Movement, { ...mov, path: [], step: null });
        moved.push(id);
      }
    }
    return moved;
  }

  get mapId(): MapId {
    return this.map.id;
  }

  /** The world's tick counter. Simulation time; never the wall clock. */
  get tick(): number {
    return this.world.tick;
  }

  get rng(): Rng {
    return this.world.rng;
  }

  get allowDiagonal(): boolean {
    return this.world.config.allowDiagonal;
  }

  /** Converts a duration to ticks, rounding up, at least 1. */
  ticksFor(ms: number): number {
    return this.world.ticksFor(ms);
  }

  /**
   * Creates an entity that is removed by itself after `lifetimeMs`
   * (projectiles, effects). Transient entities are never saved.
   */
  spawnTransient(lifetimeMs: number): EntityId {
    const id = this.entities.create();
    this.entities.set(id, Transient, { expiresAt: this.tick + this.ticksFor(lifetimeMs) });
    return id;
  }

  /** Queues an intent for the next tick. It is validated when handled. */
  queueIntent(intent: QueuedIntent): void {
    this.queue.push(intent);
  }

  /** Placed stairs, portals and triggers on a tile. */
  featuresAt(x: number, y: number, floor: number): readonly PlacedEntity[] {
    return this.features.get(featureKey(x, y, floor)) ?? [];
  }

  /** Where stepping onto this tile takes a walker on this map (stairs), or null. */
  stairsTarget(x: number, y: number, floor: number): FloorPoint | null {
    for (const f of this.featuresAt(x, y, floor)) {
      if (f.type !== 'stairs') continue;
      const to = f.props.to;
      if (typeof to !== 'object' || to === null || !('floor' in to) || typeof to.floor !== 'number') continue;
      const tx = 'x' in to && typeof to.x === 'number' ? to.x : x;
      const ty = 'y' in to && typeof to.y === 'number' ? to.y : y;
      return { x: tx, y: ty, floor: to.floor };
    }
    return null;
  }

  /** True if an entity (other than `except`) that blocks movement stands on or has reserved the tile. */
  isOccupied(x: number, y: number, floor: number, except?: EntityId): boolean {
    return this.index.at(x, y, floor).some((id) => id !== except && this.entities.get(id, Blocker)?.movement === true);
  }

  /** True if `entity` could enter the tile now. */
  isFree(x: number, y: number, floor: number, entity?: EntityId): boolean {
    return !this.grid.blocksMove(x, y, floor) && !this.isOccupied(x, y, floor, entity);
  }

  /** True if nothing between the two tiles on a floor blocks sight: tiles, or entities that block sight. */
  canSee(from: FloorPoint, to: { x: number; y: number }): boolean {
    const floor = from.floor;
    return hasLineOfSight(
      from,
      to,
      (x, y) =>
        this.grid.blocksSight(x, y, floor) ||
        this.index.at(x, y, floor).some((id) => {
          const p = this.entities.get(id, Position);
          return p?.x === x && p.y === y && this.entities.get(id, Blocker)?.sight === true;
        }),
    );
  }

  /**
   * The nearest free tile to `near` on its floor (breadth-first, fixed
   * neighbour order), or null. `near` itself is taken when free; another
   * tile is passed over if it holds a portal or a trigger, so an arrival
   * that is pushed aside does not land on one (it would not fire), unless
   * no other free tile is left.
   */
  findFreeTile(near: FloorPoint): FloorPoint | null {
    const { width, height } = this.grid;
    if (!this.grid.hasFloor(near.floor)) return null;
    if (this.isFree(near.x, near.y, near.floor)) return near;
    const seen = new Set<number>([near.y * width + near.x]);
    const queue: FloorPoint[] = [near];
    let fallback: FloorPoint | null = null;
    for (let i = 0; i < queue.length; i++) {
      const p = queue[i];
      if (p === undefined) break;
      if (i > 0 && this.isFree(p.x, p.y, p.floor)) {
        if (!this.featuresAt(p.x, p.y, p.floor).some((f) => f.type === 'portal' || f.type === 'trigger')) return p;
        fallback ??= p;
      }
      for (const [dx, dy] of [
        [0, -1],
        [1, 0],
        [0, 1],
        [-1, 0],
      ] as const) {
        const x = p.x + dx;
        const y = p.y + dy;
        if (x < 0 || y < 0 || x >= width || y >= height || seen.has(y * width + x)) continue;
        seen.add(y * width + x);
        queue.push({ x, y, floor: p.floor });
      }
    }
    return fallback;
  }

  /** The tile ID on a layer, with this instance's overrides. */
  tileAt(x: number, y: number, floor: number, layer: string): number {
    return this.overrides.get(`${floor}:${x},${y}:${layer}`) ?? getTile(this.map, floor, layer, x, y);
  }

  /**
   * Changes one tile in this instance only (the template stays as it is),
   * e.g. a door opening or a wall built by a player.
   */
  setTile(x: number, y: number, floor: number, layer: string, tile: number): void {
    if (!this.grid.inBounds(x, y) || !this.grid.hasFloor(floor))
      throw new Error(`(${x}, ${y}) floor ${floor} is outside the map.`);
    if (!this.map.meta.layers.some((l) => l.id === layer)) throw new Error(`Unknown layer '${layer}'.`);
    const key = `${floor}:${x},${y}:${layer}`;
    const before = this.overrides.get(key);
    const override = tile === getTile(this.map, floor, layer, x, y) ? undefined : tile;
    if (override === undefined) this.overrides.delete(key);
    else this.overrides.set(key, override);
    if (override !== before) for (const fn of this.tileWatchers) fn({ x, y, floor, layer, tile: override ?? null });
    this.grid.recompute(this.world.project, this.map, x, y, floor, (l) => this.tileAt(x, y, floor, l));
    this.events.emit(TileChangedEvent, { x, y, floor, layer, tile });
    this.evictFromBlocked([{ x, y, floor }]);
  }

  /** Calls `fn` after every change to this instance's tile overrides. Used to know what to save. */
  watchTiles(fn: (change: TileOverrideChange) => void): void {
    this.tileWatchers.push(fn);
  }

  /** Removes this instance's override of a tile, so the template's tile shows again. */
  clearTile(x: number, y: number, floor: number, layer: string): void {
    if (!this.overrides.has(`${floor}:${x},${y}:${layer}`)) return;
    this.setTile(x, y, floor, layer, getTile(this.map, floor, layer, x, y));
  }

  /** This instance's tile overrides, sorted. */
  tileOverrides(): { x: number; y: number; floor: number; layer: string; tile: number }[] {
    return [...this.overrides.entries()]
      .map(([k, tile]) => {
        const [floor = '0', xy = '', layer = ''] = k.split(':');
        const [x = '0', y = '0'] = xy.split(',');
        return { x: Number(x), y: Number(y), floor: Number(floor), layer, tile };
      })
      .sort((a, b) => a.floor - b.floor || a.y - b.y || a.x - b.x || (a.layer < b.layer ? -1 : 1));
  }

  /** Asks to move an entity to another map once this tick ends (a portal). */
  requestTransfer(entity: EntityId, to: TransferTarget): void {
    this.transfers.push({ entity, to });
  }

  /** Transfer requests made this tick, in order; clears them. */
  takeTransfers(): TransferRequest[] {
    const out = this.transfers;
    this.transfers = [];
    return out;
  }

  /** Runs one tick's intents and systems. The world then handles transfers and calls `flush`. */
  run(): IntentOutcome[] {
    const queued = this.queue;
    this.queue = [];
    const outcomes: IntentOutcome[] = queued.map((intent) => ({
      entity: intent.entity,
      seq: intent.seq,
      name: intent.name,
      result: this.world.intents.handle(this, intent),
    }));
    for (const system of this.world.orderedSystems()) {
      if (system.every === undefined || this.tick % system.every === 0) system.run(this);
    }
    this.scheduler.run(this.tick);
    for (const id of this.entities.with(Transient)) {
      if ((this.entities.get(id, Transient)?.expiresAt ?? 0) <= this.tick) this.entities.destroy(id);
    }
    return outcomes;
  }

  /** Collects this tick's events and entity changes. */
  flush(outcomes: readonly IntentOutcome[]): InstanceTickResult {
    return { instance: this, outcomes, events: this.events.flush(), changes: this.entities.takeChanges() };
  }
}

/** The world-unique key of an instance. */
export const instanceKeyOf = (mapId: string, instanceKey: string): string => `${mapId}#${instanceKey}`;
