import { CHUNK_SIZE, type EditOp, type PlacedEntity, type Problem } from '@flagstone-engine/schema';

/** A tileset as the editor gets it: what the renderer needs, its file and its stored value. */
export interface EditorTileset {
  readonly id: string;
  readonly image: string;
  readonly columns: number;
  readonly count: number;
  readonly margin: number;
  readonly spacing: number;
  readonly tiles: Readonly<
    Record<
      string,
      {
        readonly blocksMove: boolean;
        readonly blocksSight: boolean;
        readonly tall: boolean;
        readonly animation?: readonly { tile: number; ms: number }[];
      }
    >
  >;
  readonly file: string;
  /** The tileset file's content (image, columns, count, margin, spacing, tiles with every property). */
  readonly value: {
    readonly image: string;
    readonly columns: number;
    readonly count: number;
    readonly margin?: number;
    readonly spacing?: number;
    readonly tiles: Readonly<Record<string, TileProps>>;
  } & Record<string, unknown>;
}

export interface TileProps {
  readonly blocksMove?: boolean;
  readonly blocksSight?: boolean;
  readonly moveCost?: number;
  readonly tall?: boolean;
  readonly tags?: readonly string[];
  readonly animation?: readonly { readonly tile: number; readonly ms: number }[];
}

export interface EditorSprite {
  readonly id: string;
  readonly image: string;
  readonly frameWidth: number;
  readonly frameHeight: number;
  readonly anchor: { readonly x: number; readonly y: number };
  readonly animations: Readonly<Record<string, { readonly frames: readonly number[]; readonly ms: number }>>;
  readonly file: string;
  /** The sprite file's content. */
  readonly value: Readonly<Record<string, unknown>>;
}

export interface EditorLayer {
  readonly id: string;
  readonly pass: 'ground' | 'sorted' | 'overhead';
}

export interface EditorMapMeta {
  readonly persistence?: { readonly entities: boolean; readonly tiles: boolean };
  readonly instancePolicy?: string;
  readonly width: number;
  readonly height: number;
  readonly floors: readonly number[];
  readonly tilesets: readonly string[];
  readonly layers: readonly EditorLayer[];
}

/** One map with its settings, placed entities and tiles. */
export interface EditorMap {
  readonly id: string;
  readonly dir: string;
  readonly meta: EditorMapMeta;
  readonly entities: readonly PlacedEntity[];
  /** `floor/cx_cy` -> layer -> CHUNK_SIZE * CHUNK_SIZE global tile IDs. */
  readonly chunks: Readonly<Record<string, Readonly<Record<string, readonly number[]>>>>;
}

export interface EditorContentEntry {
  readonly id: string;
  readonly file: string;
  readonly path: string;
  readonly raw: unknown;
}

/** The whole game as the editor gets it from the server. */
export interface EditorGame {
  readonly id: string;
  readonly name: string;
  readonly tileSize: number;
  readonly playerSprite: string;
  /** The map new characters start on; the editor opens it first. */
  readonly startMap: string;
  readonly tilesets: readonly EditorTileset[];
  readonly sprites: readonly EditorSprite[];
  readonly maps: readonly EditorMap[];
  readonly prefabs: readonly { readonly id: string; readonly file: string; readonly value: PrefabValue }[];
  readonly scripts: readonly string[];
  readonly contentTypes: readonly string[];
  readonly entityTypes: readonly string[];
  readonly content: Readonly<Record<string, readonly EditorContentEntry[]>>;
  /** Running instances of every map (live mode). */
  readonly instances?: readonly EditorInstance[];
}

export interface PrefabValue {
  readonly width: number;
  readonly height: number;
  readonly tilesets: readonly string[];
  readonly layers: Readonly<Record<string, readonly (readonly number[])[]>>;
  readonly entities?: readonly unknown[];
}

/** The project at one version: the game, its problems, and what undo and redo would do. */
export interface Snapshot {
  readonly version: number;
  readonly problems: readonly Problem[];
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly undoLabel: string | null;
  readonly redoLabel: string | null;
  readonly game: EditorGame | null;
}

export type JsonSchema = Readonly<Record<string, unknown>>;

/** JSON Schemas the editor makes its forms from: core files, module content types and placed entity types. */
export interface Schemas {
  readonly core: Readonly<Record<string, JsonSchema>>;
  readonly content: Readonly<Record<string, JsonSchema>>;
  readonly entities: Readonly<Record<string, JsonSchema>>;
}

/** The server's answer to an edit, an undo or a redo. */
export interface EditResult {
  readonly ok: boolean;
  /** Refused: why. Applied: notes about the edit, then the project's problems. */
  readonly problems: readonly Problem[];
  readonly files?: readonly string[];
  readonly version?: number;
  readonly canUndo?: boolean;
  readonly canRedo?: boolean;
}

/** A running instance of a map, as the editor's target picker lists it. */
export interface EditorInstance {
  readonly key: string;
  readonly mapId: string;
  readonly instance: string;
  readonly players: number;
}

export type { EditOp };

export const chunkKeyOf = (floor: number, x: number, y: number): string =>
  `${floor}/${Math.floor(x / CHUNK_SIZE)}_${Math.floor(y / CHUNK_SIZE)}`;

/** The tile at a cell of a map (0 when empty or outside). */
export function tileAt(map: EditorMap, floor: number, layer: string, x: number, y: number): number {
  if (x < 0 || y < 0 || x >= map.meta.width || y >= map.meta.height) return 0;
  const cells = map.chunks[chunkKeyOf(floor, x, y)]?.[layer];
  return cells?.[(y % CHUNK_SIZE) * CHUNK_SIZE + (x % CHUNK_SIZE)] ?? 0;
}

/** First global tile ID of each of the map's tilesets (Tiled-style: the first starts at 1). */
export function firstGids(game: EditorGame, mapTilesets: readonly string[]): Map<string, number> {
  const out = new Map<string, number>();
  let next = 1;
  for (const id of mapTilesets) {
    out.set(id, next);
    next += game.tilesets.find((t) => t.id === id)?.count ?? 0;
  }
  return out;
}

/** Which tileset and index a global tile ID of a map is. */
export function resolveTile(
  game: EditorGame,
  mapTilesets: readonly string[],
  gid: number,
): { tileset: EditorTileset; index: number } | undefined {
  if (gid <= 0) return undefined;
  let first = 1;
  for (const id of mapTilesets) {
    const t = game.tilesets.find((s) => s.id === id);
    if (t === undefined) return undefined;
    if (gid < first + t.count) return { tileset: t, index: gid - first };
    first += t.count;
  }
  return undefined;
}

/** Does any tile of this cell (on any layer) block movement, or sight? */
export function cellBlocks(
  game: EditorGame,
  map: EditorMap,
  floor: number,
  x: number,
  y: number,
  what: 'blocksMove' | 'blocksSight',
): boolean {
  for (const layer of map.meta.layers) {
    const r = resolveTile(game, map.meta.tilesets, tileAt(map, floor, layer.id, x, y));
    if (r !== undefined && r.tileset.tiles[String(r.index)]?.[what] === true) return true;
  }
  return false;
}
