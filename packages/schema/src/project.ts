import type { GameConfig } from './config.ts';
import {
  CHUNK_SIZE,
  type MapFile,
  type PlacedEntity,
  type PrefabFile,
  type SpriteFile,
  type TileProperties,
  type TilesetFile,
} from './content.ts';
import type { MapId, SpriteId, TilesetId } from './ids.ts';

/** Size of an image file, or null if it could not be read. */
export type ImageInfo = { readonly width: number; readonly height: number } | null;

/**
 * Everything a project loader needs, without touching the disk: the
 * evaluated config, the text of every file under `content/` and the sizes
 * of images. Paths are project-relative with `/` separators.
 */
export interface ProjectSource {
  readonly configFile: string;
  readonly config: unknown;
  readonly files: ReadonlyMap<string, string>;
  readonly images: ReadonlyMap<string, ImageInfo>;
  /** Other asset files under `content/` that content may name (`fileRef`): sounds. */
  readonly assets?: ReadonlySet<string>;
}

/** A loaded tileset: its file's content, ID and paths. */
export interface TilesetDef extends TilesetFile {
  readonly id: TilesetId;
  readonly file: string;
  /** Project-relative path of the image. */
  readonly imagePath: string;
}

/** A loaded sprite: its file's content, ID and paths. */
export interface SpriteDef extends SpriteFile {
  readonly id: SpriteId;
  readonly file: string;
  readonly imagePath: string;
}

/** A loaded prefab: its file's content, ID and path. */
export interface PrefabDef extends PrefabFile {
  readonly id: string;
  readonly file: string;
}

/** One layer of one chunk: CHUNK_SIZE * CHUNK_SIZE global tile IDs, row-major. 0 is empty. */
export type ChunkLayer = number[];
/** Layers of one chunk by layer ID. */
export type ChunkData = Map<string, ChunkLayer>;

/** A loaded map: its settings, tiles and placed entities. */
export interface MapDef {
  readonly id: MapId;
  /** Project-relative folder, e.g. `content/maps/town`. */
  readonly dir: string;
  meta: MapFile;
  /** Chunks by `chunkKey(floor, cx, cy)`. Missing chunks are empty. */
  readonly chunks: Map<string, ChunkData>;
  entities: PlacedEntity[];
}

/** A loaded game project. Mutable: edit operations change it in place. */
export interface Project {
  config: GameConfig;
  readonly configFile: string;
  readonly tilesets: Map<string, TilesetDef>;
  readonly sprites: Map<string, SpriteDef>;
  readonly maps: Map<string, MapDef>;
  readonly prefabs: Map<string, PrefabDef>;
  readonly images: Map<string, ImageInfo>;
  /** Sound files under `content/` (`.wav`, `.ogg`, `.mp3`), project-relative. */
  readonly assets: Set<string>;
  /** Text of loaded files, for line numbers in problems. */
  readonly sources: Map<string, string>;
  /**
   * Content whose file exists but failed to load, as `<kind>:<id>` (e.g.
   * `tilesets:demo:terrain`). Checks treat these as known so one broken
   * file does not cause a cascade of unknown-reference problems. An array
   * content file with an object that failed is also here as `file:<path>`.
   */
  readonly broken: Set<string>;
  /** Module content (`content/<type>/`): type -> ID -> entry. Values are parsed by the type's schema. */
  readonly content: Map<string, Map<string, ContentEntry>>;
}

/** Extensions of asset files other than images that content may name (`fileRef`). */
export const ASSET_EXTENSIONS: readonly string[] = ['.wav', '.ogg', '.mp3'];

/** One module content object and where it came from. */
export interface ContentEntry {
  readonly id: string;
  /** Parsed by the type's schema (defaults filled in). */
  readonly value: unknown;
  /** The object as written in its file (with `id` and `$schema` if it has them), for writing it back. */
  readonly raw: unknown;
  readonly file: string;
  /** JSON pointer of the object in its file (`/` or `/3` in an array file). */
  readonly path: string;
}

/** The content every game has, by its field in `Project`. Module content is kept apart. */
export type ContentKind = 'tilesets' | 'sprites' | 'maps' | 'prefabs';

/** True if this content's file exists but failed to load. */
export const isBroken = (project: Project, kind: ContentKind, id: string): boolean =>
  project.broken.has(`${kind}:${id}`);

/** IDs of this kind that exist, loaded or broken: the candidates for "Did you mean". */
export function knownIds(project: Project, kind: ContentKind): string[] {
  const prefix = `${kind}:`;
  const broken = [...project.broken].filter((b) => b.startsWith(prefix)).map((b) => b.slice(prefix.length));
  return [...project[kind].keys(), ...broken];
}

/** The key of a chunk in `MapDef.chunks`: `<floor>/<cx>_<cy>`. */
export const chunkKey = (floor: number, cx: number, cy: number): string => `${floor}/${cx}_${cy}`;

/** The floor and chunk a `chunkKey` stands for. Throws on anything else. */
export function parseChunkKey(key: string): { floor: number; cx: number; cy: number } {
  const m = /^(-?\d+)\/(\d+)_(\d+)$/.exec(key);
  if (m === null) throw new Error(`Bad chunk key ${key}`);
  return { floor: Number(m[1]), cx: Number(m[2]), cy: Number(m[3]) };
}

/** The project-relative path of a chunk's file. */
export const chunkFilePath = (map: MapDef, floor: number, cx: number, cy: number): string =>
  `${map.dir}/chunks/${floor}/${cx}_${cy}.json`;

/** The global tile ID at a cell, 0 if empty. */
export function getTile(map: MapDef, floor: number, layer: string, x: number, y: number): number {
  const chunk = map.chunks.get(chunkKey(floor, Math.floor(x / CHUNK_SIZE), Math.floor(y / CHUNK_SIZE)));
  return chunk?.get(layer)?.[(y % CHUNK_SIZE) * CHUNK_SIZE + (x % CHUNK_SIZE)] ?? 0;
}

/** Sets a cell and returns the previous global tile ID. Creates chunks and layers as needed. */
export function setTile(map: MapDef, floor: number, layer: string, x: number, y: number, tile: number): number {
  const key = chunkKey(floor, Math.floor(x / CHUNK_SIZE), Math.floor(y / CHUNK_SIZE));
  let chunk = map.chunks.get(key);
  if (chunk === undefined) {
    if (tile === 0) return 0;
    chunk = new Map();
    map.chunks.set(key, chunk);
  }
  let cells = chunk.get(layer);
  if (cells === undefined) {
    if (tile === 0) return 0;
    cells = new Array<number>(CHUNK_SIZE * CHUNK_SIZE).fill(0);
    chunk.set(layer, cells);
  }
  const i = (y % CHUNK_SIZE) * CHUNK_SIZE + (x % CHUNK_SIZE);
  const previous = cells[i] ?? 0;
  cells[i] = tile;
  return previous;
}

/** The first global ID of each tileset a map lists (Tiled-style: IDs start at 1, 0 is empty). */
export function firstGids(project: Project, tilesetIds: readonly string[]): number[] {
  const out: number[] = [];
  let next = 1;
  for (const id of tilesetIds) {
    out.push(next);
    next += project.tilesets.get(id)?.count ?? 0;
  }
  return out;
}

/** One past the largest valid global ID for a tileset list. */
export function gidLimit(project: Project, tilesetIds: readonly string[]): number {
  return tilesetIds.reduce((n, id) => n + (project.tilesets.get(id)?.count ?? 0), 1);
}

/** Resolves a global tile ID to its tileset and local index. */
export function resolveGid(
  project: Project,
  tilesetIds: readonly string[],
  gid: number,
): { tileset: TilesetDef; index: number } | null {
  if (gid <= 0) return null;
  let first = 1;
  for (const id of tilesetIds) {
    const tileset = project.tilesets.get(id);
    if (tileset === undefined) return null;
    if (gid < first + tileset.count) return { tileset, index: gid - first };
    first += tileset.count;
  }
  return null;
}

const NO_PROPS: TileProperties = { blocksMove: false, blocksSight: false, moveCost: 1, tall: false, tags: [] };

/** Properties of a global tile ID on a map (defaults for empty or unknown tiles). */
export function tileProperties(project: Project, map: MapDef, gid: number): TileProperties {
  const r = resolveGid(project, map.meta.tilesets, gid);
  return r === null ? NO_PROPS : (r.tileset.tiles[String(r.index)] ?? NO_PROPS);
}

/** True if any layer at the cell blocks movement. */
/**
 * True if nobody can stand on the cell: a tile on any layer blocks movement,
 * or no layer has a tile there (empty space, e.g. beside an upper floor).
 */
export function cellBlocksMove(project: Project, map: MapDef, floor: number, x: number, y: number): boolean {
  let empty = true;
  for (const l of map.meta.layers) {
    const gid = getTile(map, floor, l.id, x, y);
    if (gid === 0) continue;
    empty = false;
    if (tileProperties(project, map, gid).blocksMove) return true;
  }
  return empty;
}

/** An empty project for a config, used by tests and `flagstone new`. */
export function emptyProject(config: GameConfig, configFile = 'flagstone.config.ts'): Project {
  return {
    config,
    configFile,
    tilesets: new Map(),
    sprites: new Map(),
    maps: new Map(),
    prefabs: new Map(),
    images: new Map(),
    assets: new Set(),
    sources: new Map(),
    broken: new Set(),
    content: new Map(),
  };
}
