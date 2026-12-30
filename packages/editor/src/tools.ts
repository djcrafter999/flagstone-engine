import type { EditOp, PlacedEntity } from '@flagstone-engine/schema';
import { type EditorGame, type EditorMap, firstGids, type PrefabValue, resolveTile, tileAt } from './model.ts';

/** A cell of the map. */
export interface Cell {
  readonly x: number;
  readonly y: number;
}

/** A block of tiles to paint: `tiles[row][col]`, 0 leaves a cell unchanged (except when erasing). */
export interface Brush {
  readonly width: number;
  readonly height: number;
  readonly tiles: readonly (readonly number[])[];
}

/** A brush of one tile, by global tile ID. */
export const singleBrush = (tile: number): Brush => ({ width: 1, height: 1, tiles: [[tile]] });

/** A rectangle between two corners, inclusive, in any order. */
export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/** The rectangle with these two cells as opposite corners, both included. */
export function rectBetween(a: Cell, b: Cell): Rect {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, w: Math.abs(a.x - b.x) + 1, h: Math.abs(a.y - b.y) + 1 };
}

/** Every cell of a rectangle, row by row. */
export function cellsOf(r: Rect): Cell[] {
  const out: Cell[] = [];
  for (let y = r.y; y < r.y + r.h; y++) for (let x = r.x; x < r.x + r.w; x++) out.push({ x, y });
  return out;
}

/** Cells on a straight line (Bresenham), so a fast drag leaves no gaps. */
export function lineCells(a: Cell, b: Cell): Cell[] {
  const out: Cell[] = [];
  let { x, y } = a;
  const dx = Math.abs(b.x - x);
  const dy = -Math.abs(b.y - y);
  const sx = x < b.x ? 1 : -1;
  const sy = y < b.y ? 1 : -1;
  let err = dx + dy;
  for (;;) {
    out.push({ x, y });
    if (x === b.x && y === b.y) return out;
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
}

/** The cells reachable from `start` over tiles equal to the start tile, on one layer (4-neighbour). */
export function floodCells(map: EditorMap, floor: number, layer: string, start: Cell, limit = 1 << 20): Cell[] {
  const { width, height } = map.meta;
  if (start.x < 0 || start.y < 0 || start.x >= width || start.y >= height) return [];
  const target = tileAt(map, floor, layer, start.x, start.y);
  const seen = new Uint8Array(width * height);
  const out: Cell[] = [];
  const stack: Cell[] = [start];
  while (stack.length > 0 && out.length < limit) {
    const c = stack.pop();
    if (c === undefined) break;
    if (c.x < 0 || c.y < 0 || c.x >= width || c.y >= height) continue;
    const i = c.y * width + c.x;
    if (seen[i] === 1) continue;
    seen[i] = 1;
    if (tileAt(map, floor, layer, c.x, c.y) !== target) continue;
    out.push(c);
    stack.push({ x: c.x + 1, y: c.y }, { x: c.x - 1, y: c.y }, { x: c.x, y: c.y + 1 }, { x: c.x, y: c.y - 1 });
  }
  return out;
}

/**
 * Paints a brush at every cell in `at` (its top-left corner on the cell),
 * or, with `tiled`, repeats the brush over the cells as a pattern anchored
 * at `origin` (rectangle and fill). Cells outside the map are dropped; the
 * last write to a cell wins. Returns the cells as `setTiles` wants them.
 */
export function paintCells(
  map: EditorMap,
  brush: Brush,
  at: readonly Cell[],
  mode: { readonly tiled: boolean; readonly origin?: Cell },
): { x: number; y: number; tile: number }[] {
  const cells = new Map<number, { x: number; y: number; tile: number }>();
  const put = (x: number, y: number, tile: number): void => {
    if (x < 0 || y < 0 || x >= map.meta.width || y >= map.meta.height) return;
    cells.set(y * map.meta.width + x, { x, y, tile });
  };
  if (mode.tiled) {
    const o = mode.origin ?? at[0] ?? { x: 0, y: 0 };
    const mod = (n: number, m: number): number => ((n % m) + m) % m;
    for (const c of at) {
      const tile = brush.tiles[mod(c.y - o.y, brush.height)]?.[mod(c.x - o.x, brush.width)] ?? 0;
      if (tile !== 0 || (brush.width === 1 && brush.height === 1)) put(c.x, c.y, tile);
    }
  } else
    for (const c of at)
      brush.tiles.forEach((row, dy) => {
        row.forEach((tile, dx) => {
          if (tile !== 0 || (brush.width === 1 && brush.height === 1)) put(c.x + dx, c.y + dy, tile);
        });
      });
  return [...cells.values()];
}

/** Drops cells whose tile would not change, so an edit touches only what it changes. */
export function changedOnly(
  map: EditorMap,
  floor: number,
  layer: string,
  cells: readonly { x: number; y: number; tile: number }[],
): { x: number; y: number; tile: number }[] {
  return cells.filter((c) => tileAt(map, floor, layer, c.x, c.y) !== c.tile);
}

/** The tiles of a rectangle on one layer, as a brush (the eyedropper over an area, copy). */
export function brushFrom(map: EditorMap, floor: number, layer: string, r: Rect): Brush {
  const tiles: number[][] = [];
  for (let y = 0; y < r.h; y++) {
    const row: number[] = [];
    for (let x = 0; x < r.w; x++) row.push(tileAt(map, floor, layer, r.x + x, r.y + y));
    tiles.push(row);
  }
  return { width: r.w, height: r.h, tiles };
}

/** A copied area: every layer's tiles and the entities inside it. */
export interface Clip {
  readonly width: number;
  readonly height: number;
  readonly layers: Readonly<Record<string, readonly (readonly number[])[]>>;
  /** Entities with positions relative to the top-left corner. */
  readonly entities: readonly PlacedEntity[];
}

/** Copies a rectangle of one floor: the given layers and the entities on it. */
export function copyArea(map: EditorMap, floor: number, layers: readonly string[], r: Rect): Clip {
  const out: Record<string, number[][]> = {};
  for (const layer of layers) out[layer] = brushFrom(map, floor, layer, r).tiles.map((row) => [...row]);
  const entities = map.entities
    .filter((e) => e.floor === floor && e.x >= r.x && e.y >= r.y && e.x < r.x + r.w && e.y < r.y + r.h)
    .map((e) => ({ ...e, x: e.x - r.x, y: e.y - r.y }));
  return { width: r.w, height: r.h, layers: out, entities };
}

/** An entity ID not used on the map, from a base name. */
export function freeEntityId(map: EditorMap, base: string, taken: ReadonlySet<string> = new Set()): string {
  const clean = base.replace(/[^a-z0-9_-]/g, '_').replace(/^_+|_+$/g, '') || 'entity';
  const used = new Set([...map.entities.map((e) => e.id), ...taken]);
  if (!used.has(clean)) return clean;
  for (let i = 2; ; i++) if (!used.has(`${clean}_${i}`)) return `${clean}_${i}`;
}

/**
 * Operations that paste a clip with its top-left corner at `at`: every
 * layer (0 cells clear when `clear` is set, otherwise leave the map tile),
 * and copies of its entities with fresh IDs.
 */
export function pasteOps(map: EditorMap, floor: number, clip: Clip, at: Cell, clear: boolean): EditOp[] {
  const ops: EditOp[] = [];
  for (const [layer, rows] of Object.entries(clip.layers)) {
    const cells: { x: number; y: number; tile: number }[] = [];
    rows.forEach((row, dy) => {
      row.forEach((tile, dx) => {
        const x = at.x + dx;
        const y = at.y + dy;
        if (x >= map.meta.width || y >= map.meta.height || x < 0 || y < 0) return;
        if (tile !== 0 || clear) cells.push({ x, y, tile });
      });
    });
    const changed = changedOnly(map, floor, layer, cells);
    if (changed.length > 0) ops.push({ op: 'setTiles', mapId: map.id, floor, layer, cells: changed });
  }
  const taken = new Set<string>();
  for (const e of clip.entities) {
    const x = at.x + e.x;
    const y = at.y + e.y;
    if (x < 0 || y < 0 || x >= map.meta.width || y >= map.meta.height) continue;
    const id = freeEntityId(map, e.id, taken);
    taken.add(id);
    ops.push({ op: 'addEntity', mapId: map.id, entity: { ...e, id, x, y, floor } });
  }
  return ops;
}

/** Operations that clear a rectangle on the given layers and remove its entities (cut, delete). */
export function clearOps(
  map: EditorMap,
  floor: number,
  layers: readonly string[],
  r: Rect,
  entities: boolean,
): EditOp[] {
  const ops: EditOp[] = [];
  for (const layer of layers) {
    const cells = changedOnly(
      map,
      floor,
      layer,
      cellsOf(r).map((c) => ({ ...c, tile: 0 })),
    );
    if (cells.length > 0) ops.push({ op: 'setTiles', mapId: map.id, floor, layer, cells });
  }
  if (entities)
    for (const e of map.entities)
      if (e.floor === floor && e.x >= r.x && e.y >= r.y && e.x < r.x + r.w && e.y < r.y + r.h)
        ops.push({ op: 'removeEntity', mapId: map.id, id: e.id });
  return ops;
}

/** Operations that move a rectangle (tiles of the given layers and its entities) by (dx, dy). */
export function moveOps(
  map: EditorMap,
  floor: number,
  layers: readonly string[],
  r: Rect,
  dx: number,
  dy: number,
): EditOp[] {
  if (dx === 0 && dy === 0) return [];
  const clip = copyArea(map, floor, layers, r);
  const ops: EditOp[] = [];
  const target = { x: r.x + dx, y: r.y + dy };
  for (const layer of layers) {
    const cells = new Map<number, { x: number; y: number; tile: number }>();
    for (const c of cellsOf(r)) cells.set(c.y * map.meta.width + c.x, { ...c, tile: 0 });
    clip.layers[layer]?.forEach((row, ry) => {
      row.forEach((tile, rx) => {
        const x = target.x + rx;
        const y = target.y + ry;
        if (x < 0 || y < 0 || x >= map.meta.width || y >= map.meta.height) return;
        cells.set(y * map.meta.width + x, { x, y, tile });
      });
    });
    const changed = changedOnly(map, floor, layer, [...cells.values()]);
    if (changed.length > 0) ops.push({ op: 'setTiles', mapId: map.id, floor, layer, cells: changed });
  }
  for (const e of map.entities)
    if (e.floor === floor && e.x >= r.x && e.y >= r.y && e.x < r.x + r.w && e.y < r.y + r.h) {
      const x = Math.min(map.meta.width - 1, Math.max(0, e.x + dx));
      const y = Math.min(map.meta.height - 1, Math.max(0, e.y + dy));
      ops.push({ op: 'updateEntity', mapId: map.id, id: e.id, patch: { x, y } });
    }
  return ops;
}

/**
 * A clip as a prefab: tile IDs translated from the map's tilesets to the
 * tilesets the clip uses, in map order.
 */
export function clipToPrefab(game: EditorGame, map: EditorMap, clip: Clip): PrefabValue {
  const used = new Set<string>();
  for (const rows of Object.values(clip.layers))
    for (const row of rows)
      for (const gid of row) {
        const r = resolveTile(game, map.meta.tilesets, gid);
        if (r !== undefined) used.add(r.tileset.id);
      }
  const tilesets = map.meta.tilesets.filter((t) => used.has(t));
  if (tilesets.length === 0 && map.meta.tilesets[0] !== undefined) tilesets.push(map.meta.tilesets[0]);
  const first = firstGids(game, tilesets);
  const layers: Record<string, number[][]> = {};
  for (const [layer, rows] of Object.entries(clip.layers)) {
    if (!rows.some((row) => row.some((t) => t !== 0))) continue;
    layers[layer] = rows.map((row) =>
      row.map((gid) => {
        const r = resolveTile(game, map.meta.tilesets, gid);
        return r === undefined ? 0 : (first.get(r.tileset.id) ?? 1) + r.index;
      }),
    );
  }
  return {
    width: clip.width,
    height: clip.height,
    tilesets,
    layers,
    ...(clip.entities.length === 0 ? {} : { entities: clip.entities }),
  };
}

/**
 * A prefab as a clip for this map: tile IDs translated into the map's
 * tilesets. Tiles from a tileset the map does not use are dropped and
 * reported.
 */
export function prefabToClip(game: EditorGame, map: EditorMap, prefab: PrefabValue): { clip: Clip; missing: string[] } {
  const mapFirst = firstGids(game, map.meta.tilesets);
  const missing = new Set<string>();
  const layers: Record<string, number[][]> = {};
  for (const [layer, rows] of Object.entries(prefab.layers)) {
    if (!map.meta.layers.some((l) => l.id === layer)) {
      missing.add(`layer ${layer}`);
      continue;
    }
    layers[layer] = rows.map((row) =>
      row.map((gid) => {
        if (gid === 0) return 0;
        const r = resolveTile(game, prefab.tilesets, gid);
        if (r === undefined) return 0;
        const base = mapFirst.get(r.tileset.id);
        if (base === undefined) {
          missing.add(r.tileset.id);
          return 0;
        }
        return base + r.index;
      }),
    );
  }
  const entities = (prefab.entities ?? [])
    .filter(isPlaced)
    .map((e) => ({ ...e, floor: e.floor ?? 0, props: e.props ?? {} }));
  return { clip: { width: prefab.width, height: prefab.height, layers, entities }, missing: [...missing] };
}

const isPlaced = (
  e: unknown,
): e is { id: string; type: string; x: number; y: number; floor?: number; props?: Record<string, unknown> } =>
  typeof e === 'object' &&
  e !== null &&
  typeof (e as { id?: unknown }).id === 'string' &&
  typeof (e as { type?: unknown }).type === 'string' &&
  typeof (e as { x?: unknown }).x === 'number' &&
  typeof (e as { y?: unknown }).y === 'number';
