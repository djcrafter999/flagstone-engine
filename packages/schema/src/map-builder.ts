import type { LayerPass, MapFileInput, PlacedEntityInput } from './content.ts';
import { type ApplyOptions, applyOps, type EditOp } from './ops.ts';
import { formatProblem, type Problem, unknownRefFix } from './problems.ts';
import { cellBlocksMove, firstGids, getTile, type MapDef, type Project } from './project.ts';

/** Thrown when a builder step is invalid. Carries the problems. */
export class MapBuildError extends Error {
  readonly problems: Problem[];
  constructor(problems: Problem[]) {
    super(problems.map(formatProblem).join('\n'));
    this.name = 'MapBuildError';
    this.problems = problems;
  }
}

/** A tile: a global ID on the map, or `<tilesetId>/<index>` (e.g. `starter:placeholder/4`). 0 is empty. */
export type TileRef = number | string;

/** The floor and layer to work on. Default: the map's first of each. */
export interface Where {
  readonly floor?: number;
  readonly layer?: string;
}

/** The size and make-up of a new map. Default: one floor, 0, with `DEFAULT_LAYERS`. */
export interface NewMapOptions {
  readonly width: number;
  readonly height: number;
  readonly tilesets: readonly string[];
  readonly floors?: readonly number[];
  readonly layers?: readonly { id: string; pass: LayerPass }[];
}

/** Default layers for new maps: ground, an object layer sorted with entities, and roofs. */
export const DEFAULT_LAYERS: readonly { id: string; pass: LayerPass }[] = [
  { id: 'ground', pass: 'ground' },
  { id: 'objects', pass: 'sorted' },
  { id: 'roof', pass: 'overhead' },
];

/**
 * Builds and edits maps through edit operations. Used by the CLI map tools
 * and by `flagstone map script` files, which export a function that
 * receives a builder. Every change is validated and can be undone with
 * `inverse`.
 */
export class MapBuilder {
  readonly project: Project;
  readonly touched = new Set<string>();
  /** Operations that undo everything this builder did, in order. */
  inverse: EditOp[] = [];
  private readonly options: ApplyOptions;

  constructor(project: Project, options: ApplyOptions = {}) {
    this.project = project;
    this.options = options;
  }

  /** Applies operations or throws MapBuildError; nothing changes if any is invalid. */
  apply(ops: readonly EditOp[]): void {
    if (ops.length === 0) return;
    const result = applyOps(this.project, ops, this.options);
    if (!result.ok) throw new MapBuildError(result.problems);
    this.inverse = [...result.inverse, ...this.inverse];
    for (const t of result.touched) this.touched.add(t);
  }

  /** A full map ID from a short name (`town` -> `<game>:town`). */
  mapId(nameOrId: string): string {
    return nameOrId.includes(':') ? nameOrId : `${this.project.config.id}:${nameOrId}`;
  }

  /** Creates an empty map and returns an editor for it. */
  newMap(nameOrId: string, options: NewMapOptions): MapEditor {
    const id = this.mapId(nameOrId);
    const map: MapFileInput = {
      width: options.width,
      height: options.height,
      floors: [...(options.floors ?? [0])],
      tilesets: [...options.tilesets],
      layers: (options.layers ?? DEFAULT_LAYERS).map((l) => ({ ...l })),
    };
    this.apply([{ op: 'putContent', type: 'maps', id, value: { map } }]);
    return this.map(id);
  }

  /** An editor for an existing map. */
  map(nameOrId: string): MapEditor {
    const id = this.mapId(nameOrId);
    const map = this.project.maps.get(id);
    if (map === undefined) {
      throw new MapBuildError([
        {
          code: 'TW1041',
          severity: 'error',
          path: '/mapId',
          message: `Unknown map '${id}'.`,
          fix: unknownRefFix('map', id, this.project.maps.keys()),
        },
      ]);
    }
    return new MapEditor(this, map);
  }
}

/** Small deterministic RNG for `scatter` (mulberry32), so scripts give the same map every run. */
function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Edits one map. Coordinates are tiles; `floor` defaults to the map's first floor, `layer` to its first layer. */
export class MapEditor {
  readonly builder: MapBuilder;
  readonly def: MapDef;

  constructor(builder: MapBuilder, def: MapDef) {
    this.builder = builder;
    this.def = def;
  }

  get id(): string {
    return this.def.id;
  }

  get width(): number {
    return this.def.meta.width;
  }

  get height(): number {
    return this.def.meta.height;
  }

  /** Resolves a tile reference (a global ID, or `<tileset>/<index>` with a full or short tileset ID) to a global ID on this map. */
  tile(ref: TileRef): number {
    if (typeof ref === 'number') return ref;
    if (/^\d+$/.test(ref)) return Number(ref);
    const slash = ref.lastIndexOf('/');
    const named = slash < 0 ? ref : ref.slice(0, slash);
    const tilesetId = named.includes(':') ? named : `${this.builder.project.config.id}:${named}`;
    const index = slash < 0 ? Number.NaN : Number(ref.slice(slash + 1));
    const i = this.def.meta.tilesets.indexOf(tilesetId as never);
    const first = firstGids(this.builder.project, this.def.meta.tilesets)[i];
    if (i < 0 || first === undefined || !Number.isInteger(index)) {
      throw new MapBuildError([
        {
          code: 'TW1047',
          severity: 'error',
          path: '/tile',
          message: `'${ref}' is not a tile on map '${this.id}'.`,
          fix: `Use a global tile ID, or <tileset>/<index> with one of: ${this.def.meta.tilesets.join(', ')}.`,
        },
      ]);
    }
    return first + index;
  }

  private where(where: Where = {}): { floor: number; layer: string } {
    return {
      floor: where.floor ?? this.def.meta.floors[0] ?? 0,
      layer: where.layer ?? this.def.meta.layers[0]?.id ?? 'ground',
    };
  }

  /** The global tile ID at a cell. */
  get(x: number, y: number, where?: Where): number {
    const w = this.where(where);
    return getTile(this.def, w.floor, w.layer, x, y);
  }

  /** True if any layer blocks movement at the cell. */
  blocked(x: number, y: number, floor?: number): boolean {
    return cellBlocksMove(this.builder.project, this.def, floor ?? this.where().floor, x, y);
  }

  /** Sets many cells in one operation. */
  cells(cells: readonly { x: number; y: number }[], tile: TileRef, where?: Where): this {
    const w = this.where(where);
    const t = this.tile(tile);
    const inside = cells.filter((c) => c.x >= 0 && c.y >= 0 && c.x < this.width && c.y < this.height);
    this.builder.apply([
      {
        op: 'setTiles',
        mapId: this.id,
        floor: w.floor,
        layer: w.layer,
        cells: inside.map((c) => ({ x: c.x, y: c.y, tile: t })),
      },
    ]);
    return this;
  }

  set(x: number, y: number, tile: TileRef, where?: Where): this {
    return this.cells([{ x, y }], tile, where);
  }

  /** Fills the whole layer. */
  fill(tile: TileRef, where?: Where): this {
    return this.rect(0, 0, this.width, this.height, tile, where);
  }

  /** Flood-fills the connected area of equal tiles (4-way) starting at (x, y). */
  floodFill(x: number, y: number, tile: TileRef, where?: Where): this {
    const w = this.where(where);
    const target = this.get(x, y, w);
    const t = this.tile(tile);
    if (target === t) return this;
    const seen = new Set<number>([y * this.width + x]);
    const out: { x: number; y: number }[] = [];
    const queue = [{ x, y }];
    for (let i = 0; i < queue.length; i++) {
      const c = queue[i];
      if (c === undefined) break;
      out.push(c);
      for (const [dx, dy] of [
        [0, -1],
        [1, 0],
        [0, 1],
        [-1, 0],
      ] as const) {
        const nx = c.x + dx;
        const ny = c.y + dy;
        if (nx < 0 || ny < 0 || nx >= this.width || ny >= this.height || seen.has(ny * this.width + nx)) continue;
        seen.add(ny * this.width + nx);
        if (this.get(nx, ny, w) === target) queue.push({ x: nx, y: ny });
      }
    }
    return this.cells(out, t, w);
  }

  /** A filled rectangle, or only its border with `outline`. */
  rect(x: number, y: number, w: number, h: number, tile: TileRef, where?: Where & { outline?: boolean }): this {
    const cells: { x: number; y: number }[] = [];
    for (let yy = y; yy < y + h; yy++) {
      for (let xx = x; xx < x + w; xx++) {
        if (where?.outline === true && xx !== x && yy !== y && xx !== x + w - 1 && yy !== y + h - 1) continue;
        cells.push({ x: xx, y: yy });
      }
    }
    return this.cells(cells, tile, where);
  }

  /** A straight line (Bresenham), both ends included. */
  line(x1: number, y1: number, x2: number, y2: number, tile: TileRef, where?: Where): this {
    const cells: { x: number; y: number }[] = [];
    let x = x1;
    let y = y1;
    const dx = Math.abs(x2 - x1);
    const dy = -Math.abs(y2 - y1);
    const sx = x1 < x2 ? 1 : -1;
    const sy = y1 < y2 ? 1 : -1;
    let err = dx + dy;
    for (;;) {
      cells.push({ x, y });
      if (x === x2 && y === y2) break;
      const e2 = 2 * err;
      if (e2 >= dy) {
        err += dy;
        x += sx;
      }
      if (e2 <= dx) {
        err += dx;
        y += sy;
      }
    }
    return this.cells(cells, tile, where);
  }

  /** A room: floor tiles inside, wall tiles on the border, optional doors cut into the wall. */
  room(
    x: number,
    y: number,
    w: number,
    h: number,
    tiles: { floor: TileRef; wall: TileRef; doors?: readonly { x: number; y: number; tile?: TileRef }[] },
    where?: Where,
  ): this {
    this.rect(x, y, w, h, tiles.wall, { ...where, outline: true });
    if (w > 2 && h > 2) this.rect(x + 1, y + 1, w - 2, h - 2, tiles.floor, where);
    for (const d of tiles.doors ?? []) this.set(d.x, d.y, d.tile ?? tiles.floor, where);
    return this;
  }

  /** Puts `tile` on `count` random cells (deterministic for a seed), optionally only where `onTile` is. */
  scatter(
    tile: TileRef,
    options: {
      count: number;
      seed: number;
      onTile?: TileRef;
      area?: { x: number; y: number; w: number; h: number };
    } & Where,
  ): this {
    const random = seeded(options.seed);
    const area = options.area ?? { x: 0, y: 0, w: this.width, h: this.height };
    const only = options.onTile === undefined ? undefined : this.tile(options.onTile);
    const picked = new Map<number, { x: number; y: number }>();
    for (let tries = 0; picked.size < options.count && tries < options.count * 20; tries++) {
      const x = area.x + Math.floor(random() * area.w);
      const y = area.y + Math.floor(random() * area.h);
      if (only !== undefined && this.get(x, y, options) !== only) continue;
      picked.set(y * this.width + x, { x, y });
    }
    return this.cells([...picked.values()], tile, options);
  }

  /** Stamps a prefab with its top-left corner at (x, y). Empty prefab cells leave the map unchanged. */
  stamp(prefabId: string, x: number, y: number, where: { floor?: number } = {}): this {
    const id = prefabId.includes(':') ? prefabId : `${this.builder.project.config.id}:${prefabId}`;
    const prefab = this.builder.project.prefabs.get(id);
    if (prefab === undefined) {
      throw new MapBuildError([
        {
          code: 'TW1048',
          severity: 'error',
          path: '/prefab',
          message: `Unknown prefab '${id}'.`,
          fix: unknownRefFix('prefab', id, this.builder.project.prefabs.keys()),
        },
      ]);
    }
    const prefabFirst = firstGids(this.builder.project, prefab.tilesets);
    const ops: EditOp[] = [];
    for (const [layer, rows] of Object.entries(prefab.layers)) {
      const cells: { x: number; y: number; tile: number }[] = [];
      rows.forEach((row, ry) => {
        row.forEach((gid, rx) => {
          if (gid === 0) return;
          // Translate the prefab's global ID into this map's global ID through the tileset it belongs to.
          let ts = prefab.tilesets.length - 1;
          while (ts > 0 && gid < (prefabFirst[ts] ?? 1)) ts--;
          const tilesetId = prefab.tilesets[ts] ?? '';
          const local = gid - (prefabFirst[ts] ?? 1);
          cells.push({ x: x + rx, y: y + ry, tile: this.tile(`${tilesetId}/${local}`) });
        });
      });
      const floor = where.floor ?? this.def.meta.floors[0] ?? 0;
      ops.push({
        op: 'setTiles',
        mapId: this.id,
        floor,
        layer,
        cells: cells.filter((c) => c.x < this.width && c.y < this.height),
      });
    }
    for (const e of prefab.entities) {
      ops.push({
        op: 'addEntity',
        mapId: this.id,
        entity: { ...e, id: `${e.id}_${x}_${y}`, x: e.x + x, y: e.y + y, floor: where.floor ?? e.floor },
      });
    }
    this.builder.apply(ops);
    return this;
  }

  /** Places an entity (spawn_point, portal, stairs, trigger, ...). */
  place(entity: PlacedEntityInput): this {
    this.builder.apply([{ op: 'addEntity', mapId: this.id, entity }]);
    return this;
  }

  removeEntity(id: string): this {
    this.builder.apply([{ op: 'removeEntity', mapId: this.id, id }]);
    return this;
  }

  /** Changes map.json properties. */
  props(patch: Partial<MapFileInput>): this {
    this.builder.apply([{ op: 'setMapProps', mapId: this.id, patch }]);
    return this;
  }
}
