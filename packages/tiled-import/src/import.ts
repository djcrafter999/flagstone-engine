import { gunzipSync, inflateSync } from 'node:zlib';
import {
  CHUNK_SIZE,
  type ChunkData,
  chunkKey,
  type LayerPass,
  type MapDef,
  MapFileSchema,
  type MapId,
  type PlacedEntity,
  PlacedEntitySchema,
  type Problem,
  type TileProperties,
  TilePropertiesSchema,
  type TilesetDef,
  type TilesetId,
} from '@flagstone-engine/schema';
import type { z } from 'zod';
import {
  type TiledLayer,
  TiledMapSchema,
  type TiledObject,
  type TiledProperty,
  type TiledTileLayer,
  type TiledTileset,
  TiledTilesetSchema,
} from './tiled.ts';

/** What `importTiled` needs. It touches no files: the caller reads and writes them. */
export interface TiledImportInput {
  /** The parsed .tmj file. */
  readonly map: unknown;
  /** The map file's path as the author knows it, for problem locations. */
  readonly mapFile: string;
  /** Reads an external tileset (`source` is relative to the map file); undefined if it does not exist. */
  readonly readTileset: (source: string) => unknown;
  readonly gameId: string;
  /** The new map is `<gameId>:<mapName>` in `content/maps/<mapName>/`. */
  readonly mapName: string;
  /** The game's `tileSize`; Tiled tiles must have this size. */
  readonly tileSize: number;
}

/** What converting a Tiled map gave: the map and tilesets, the images to copy, and the problems. */
export interface TiledImportResult {
  /** The converted map, or null if errors prevent it. */
  readonly map: MapDef | null;
  readonly tilesets: TilesetDef[];
  /** Images to copy: `from` relative to the map file's folder, `to` project-relative. */
  readonly images: { readonly from: string; readonly to: string }[];
  /** Errors stop the import; warnings name everything that was dropped or changed. */
  readonly problems: Problem[];
}

const FLIP_FLAGS = 0xf0000000;
const PASSES: readonly LayerPass[] = ['ground', 'sorted', 'overhead'];
const TILE_PROPS = new Set(['blocksMove', 'blocksSight', 'moveCost', 'tall', 'tags']);

/** Lowercase letters, digits, `_` and `-`, as content IDs need. */
export function slug(name: string): string {
  const s = name
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return s === '' ? 'unnamed' : s;
}

function dirOf(path: string): string {
  const i = path.lastIndexOf('/');
  return i < 0 ? '' : path.slice(0, i + 1);
}

/** Joins a path relative to a folder, resolving `.` and `..`. */
function joinPath(dir: string, rel: string): string {
  const out: string[] = [];
  for (const part of `${dir}${rel}`.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..' && out.length > 0 && out.at(-1) !== '..') out.pop();
    else out.push(part);
  }
  return out.join('/');
}

function extOf(path: string): string {
  const m = /\.[A-Za-z0-9]+$/.exec(path);
  return m === null ? '.png' : m[0].toLowerCase();
}

/** Property values as plain data; `a.b` names nest (`to.map` -> `{to: {map}}`). */
export function propsOf(properties: readonly TiledProperty[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const p of properties) {
    const path = p.name.split('.');
    let target = out;
    for (const key of path.slice(0, -1)) {
      const next = target[key];
      if (typeof next === 'object' && next !== null && !Array.isArray(next)) target = next as Record<string, unknown>;
      else {
        const created: Record<string, unknown> = {};
        target[key] = created;
        target = created;
      }
    }
    target[path.at(-1) ?? p.name] = p.value;
  }
  return out;
}

interface LayerName {
  readonly floor: number;
  readonly pass: LayerPass;
  readonly id: string;
}

/** Problems collected while importing one map file. */
class Problems {
  readonly list: Problem[] = [];
  private readonly file: string;
  constructor(file: string) {
    this.file = file;
  }
  error(code: string, path: string, message: string, fix: string, file = this.file): void {
    this.list.push({ code, severity: 'error', file, path, message, fix });
  }
  warn(code: string, path: string, message: string, fix: string, file = this.file): void {
    this.list.push({ code, severity: 'warning', file, path, message, fix });
  }
  get failed(): boolean {
    return this.list.some((p) => p.severity === 'error');
  }
}

/** `f1/sorted/walls` -> floor 1, pass sorted, layer `walls`. Each part is optional except the name. */
function parseLayerName(name: string, at: string, problems: Problems): LayerName {
  let floor = 0;
  let pass: LayerPass = 'ground';
  const rest: string[] = [];
  for (const part of name.split('/')) {
    const f = /^f(-?\d+)$/.exec(part);
    if (f !== null) floor = Number(f[1]);
    else if ((PASSES as readonly string[]).includes(part)) pass = part as LayerPass;
    else if (part !== '') rest.push(part);
  }
  const raw = rest.join('_');
  const id = raw === '' ? pass : slug(raw);
  if (raw !== '' && id !== raw)
    problems.warn(
      'TW1067',
      at,
      `Layer '${name}' becomes layer '${id}' (layer IDs use lowercase letters, digits, _ and -).`,
      `Rename the layer in Tiled to f${floor}/${pass}/${id} to keep the name.`,
    );
  return { floor, pass, id };
}

/** Layer `data` as raw global IDs (with Tiled's flip flags), decoding base64 and zlib/gzip. */
function decodeData(layer: TiledTileLayer, at: string, problems: Problems): number[] | null {
  if (Array.isArray(layer.data)) return layer.data;
  if (typeof layer.data !== 'string') {
    problems.error(
      'TW1068',
      at,
      `Layer '${layer.name}' has no tile data (infinite maps store chunks).`,
      'Turn off "Infinite" in Tiled (Map > Map Properties) and save again.',
    );
    return null;
  }
  if (layer.compression === 'zstd') {
    problems.error(
      'TW1068',
      `${at}/compression`,
      `Layer '${layer.name}' uses zstd compression, which the importer cannot read.`,
      'In Tiled set Map > Map Properties > Tile Layer Format to CSV or Base64 (zlib) and save again.',
    );
    return null;
  }
  let bytes: Uint8Array = Buffer.from(layer.data, 'base64');
  try {
    if (layer.compression === 'zlib') bytes = inflateSync(bytes);
    if (layer.compression === 'gzip') bytes = gunzipSync(bytes);
  } catch {
    problems.error(
      'TW1068',
      `${at}/data`,
      `Layer '${layer.name}' has tile data that does not decompress.`,
      'Save the map again in Tiled.',
    );
    return null;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out: number[] = [];
  for (let i = 0; i + 3 < bytes.byteLength; i += 4) out.push(view.getUint32(i, true));
  return out;
}

function formatZod(error: z.ZodError): string {
  return error.issues
    .slice(0, 3)
    .map((i) => `${i.path.length === 0 ? '' : `/${i.path.join('/')}: `}${i.message}`)
    .join('; ');
}

interface ImportedTileset {
  readonly def: TilesetDef;
  /** Tiled's first global ID for this tileset in the map. */
  readonly tiledFirst: number;
  /** Flagstone's first global ID (tilesets are numbered back to back from 1). */
  readonly first: number;
}

function tileProperties(
  tileset: TiledTileset,
  file: string,
  at: string,
  problems: Problems,
): Record<string, TileProperties> {
  const out: Record<string, TileProperties> = {};
  tileset.tiles.forEach((tile, i) => {
    const where = `${at}/tiles/${i}`;
    const raw: Record<string, unknown> = {};
    for (const p of tile.properties) {
      if (!TILE_PROPS.has(p.name)) {
        problems.warn(
          'TW1065',
          `${where}/properties`,
          `Tile ${tile.id} of '${tileset.name}' has property '${p.name}', which is not a tile property; it is dropped.`,
          'Tile properties are blocksMove, blocksSight, moveCost, tall and tags (comma-separated).',
          file,
        );
        continue;
      }
      raw[p.name] =
        p.name === 'tags' && typeof p.value === 'string'
          ? p.value
              .split(',')
              .map((t) => t.trim())
              .filter((t) => t !== '')
          : p.value;
    }
    if (tile.animation !== undefined && tile.animation.length > 0)
      raw.animation = tile.animation.map((f) => ({ tile: f.tileid, ms: f.duration }));
    const cls = tile.class ?? tile.type;
    if (cls !== undefined && cls !== '')
      problems.warn(
        'TW1065',
        `${where}/class`,
        `Tile ${tile.id} of '${tileset.name}' has class '${cls}', which is dropped.`,
        'Use tile properties or tags instead.',
        file,
      );
    if (tile.objectgroup !== undefined)
      problems.warn(
        'TW1065',
        `${where}/objectgroup`,
        `Tile ${tile.id} of '${tileset.name}' has collision shapes, which are dropped.`,
        'Mark blocking tiles with the boolean property blocksMove.',
        file,
      );
    if (Object.keys(raw).length === 0) return;
    const parsed = TilePropertiesSchema.safeParse(raw);
    if (!parsed.success) {
      problems.warn(
        'TW1065',
        `${where}/properties`,
        `Tile ${tile.id} of '${tileset.name}' has invalid properties (${formatZod(parsed.error)}); they are dropped.`,
        'blocksMove, blocksSight and tall are booleans; moveCost is a positive number.',
        file,
      );
      return;
    }
    out[String(tile.id)] = parsed.data;
  });
  return out;
}

function importTilesets(
  input: TiledImportInput,
  refs: unknown[],
  problems: Problems,
): { tilesets: ImportedTileset[]; images: { from: string; to: string }[] } {
  const out: ImportedTileset[] = [];
  const images: { from: string; to: string }[] = [];
  const used = new Set<string>();
  let next = 1;
  for (const [i, ref] of refs.entries()) {
    const at = `/tilesets/${i}`;
    if (typeof ref !== 'object' || ref === null || !('firstgid' in ref) || typeof ref.firstgid !== 'number') {
      problems.error('TW1062', at, 'This tileset entry has no firstgid.', 'Save the map again in Tiled.');
      continue;
    }
    let raw: unknown = ref;
    let file = input.mapFile;
    let where = at;
    let base = '';
    if ('source' in ref && typeof ref.source === 'string') {
      raw = input.readTileset(ref.source);
      file = joinPath(dirOf(input.mapFile), ref.source);
      where = '/';
      base = dirOf(ref.source);
      if (raw === undefined) {
        problems.error(
          'TW1062',
          `${at}/source`,
          `Tileset file '${ref.source}' does not exist.`,
          'Keep .tsj files where the map expects them, or embed the tileset in the map in Tiled.',
        );
        continue;
      }
      if (ref.source.endsWith('.tsx'))
        problems.error(
          'TW1062',
          `${at}/source`,
          `Tileset '${ref.source}' is in XML (.tsx); the importer reads JSON.`,
          'In Tiled open the tileset and use File > Export As... > JSON tileset (.tsj), then point the map at it.',
        );
    }
    const parsed = TiledTilesetSchema.safeParse(raw);
    if (!parsed.success) {
      problems.error(
        'TW1062',
        where,
        `This is not a Tiled tileset: ${formatZod(parsed.error)}.`,
        'Export it from Tiled as a JSON tileset (.tsj).',
        file,
      );
      continue;
    }
    const t = parsed.data;
    if (t.image === undefined) {
      problems.error(
        'TW1062',
        where,
        `Tileset '${t.name}' is a collection of images; tilesets need one image.`,
        'Combine the images into one sheet (for example with `flagstone art`) and make a tileset from it.',
        file,
      );
      continue;
    }
    if (t.tilewidth !== input.tileSize || t.tileheight !== input.tileSize) {
      problems.error(
        'TW1062',
        `${where}/tilewidth`,
        `Tileset '${t.name}' has ${t.tilewidth}x${t.tileheight} tiles; the game uses ${input.tileSize}x${input.tileSize}.`,
        `Use a tileset with ${input.tileSize} px tiles, or change tileSize in flagstone.config.ts.`,
        file,
      );
      continue;
    }
    for (const [key, what] of [
      ['wangsets', 'terrain (Wang) sets'],
      ['tileoffset', 'a tile offset'],
    ] as const)
      if (t[key] !== undefined)
        problems.warn(
          'TW1065',
          `${where}/${key}`,
          `Tileset '${t.name}' has ${what}, which are dropped.`,
          'None needed: the tiles themselves are imported.',
          file,
        );
    if (t.properties.length > 0)
      problems.warn(
        'TW1065',
        `${where}/properties`,
        `Tileset '${t.name}' has its own properties, which are dropped.`,
        'Put properties on tiles (blocksMove, blocksSight, moveCost, tall, tags).',
        file,
      );
    let name = slug(t.name);
    for (let n = 2; used.has(name); n++) name = `${slug(t.name)}_${n}`;
    used.add(name);
    const image = `${name}${extOf(t.image)}`;
    const def: TilesetDef = {
      id: `${input.gameId}:${name}` as TilesetId,
      file: `content/tilesets/${name}.tileset.json`,
      imagePath: `content/tilesets/${image}`,
      image,
      columns: Math.max(1, t.columns),
      count: Math.max(1, t.tilecount),
      margin: t.margin,
      spacing: t.spacing,
      tiles: tileProperties(t, file, where, problems),
    };
    out.push({ def, tiledFirst: ref.firstgid, first: next });
    next += def.count;
    images.push({ from: joinPath(base, t.image), to: def.imagePath });
  }
  return { tilesets: out, images };
}

interface FlatLayer {
  readonly layer: TiledLayer;
  readonly name: string;
  readonly at: string;
}

/** Layers with group names joined in front (`f1` group + `walls` -> `f1/walls`); groups' own settings warn. */
function flatten(layers: readonly TiledLayer[], prefix: string, at: string, problems: Problems): FlatLayer[] {
  const out: FlatLayer[] = [];
  layers.forEach((layer, i) => {
    const where = `${at}/${i}`;
    const name = prefix === '' ? layer.name : `${prefix}/${layer.name}`;
    if (layer.type === 'group') out.push(...flatten(layer.layers, name, `${where}/layers`, problems));
    else out.push({ layer, name, at: where });
  });
  return out;
}

function layerLooks(flat: FlatLayer, problems: Problems): void {
  const l = flat.layer;
  const dropped: string[] = [];
  if (!l.visible) dropped.push('hidden (imported anyway)');
  if (l.opacity !== 1) dropped.push(`opacity ${l.opacity}`);
  if (l.offsetx !== 0 || l.offsety !== 0) dropped.push('an offset');
  if ('parallaxx' in l && (l.parallaxx !== 1 || l.parallaxy !== 1)) dropped.push('parallax');
  if ('tintcolor' in l && l.tintcolor !== undefined) dropped.push('a tint');
  if (l.properties.length > 0) dropped.push('properties');
  if (dropped.length > 0)
    problems.warn(
      'TW1063',
      flat.at,
      `Layer '${flat.name}' has ${dropped.join(', ')}, which the engine does not support.`,
      'Remove these settings in Tiled, or ignore this warning if the import looks right.',
    );
}

function placeObject(
  obj: TiledObject,
  floor: number,
  at: string,
  map: { width: number; height: number; tw: number; th: number },
  ids: Set<string>,
  problems: Problems,
): PlacedEntity | null {
  const type = obj.class ?? obj.type ?? '';
  if (obj.template !== undefined) {
    problems.warn(
      'TW1066',
      at,
      `Object ${obj.id} uses template '${obj.template}', which is not read; it is skipped.`,
      'Detach the template in Tiled (right-click > Detach).',
    );
    return null;
  }
  if (type === '') {
    problems.warn(
      'TW1066',
      at,
      `Object ${obj.id}${obj.name === '' ? '' : ` '${obj.name}'`} has no class, so it has no entity type; it is skipped.`,
      "Set the object's Class in Tiled to an entity type such as portal, stairs, spawn_point or trigger.",
    );
    return null;
  }
  const x = Math.floor(obj.x / map.tw);
  const y = Math.floor((obj.gid === undefined ? obj.y : obj.y - 1) / map.th);
  if (x < 0 || y < 0 || x >= map.width || y >= map.height) {
    problems.warn(
      'TW1066',
      at,
      `Object ${obj.id} at (${obj.x}, ${obj.y}) px is outside the map; it is skipped.`,
      'Move it onto the map in Tiled.',
    );
    return null;
  }
  const shape =
    obj.ellipse === true
      ? 'an ellipse'
      : obj.polygon !== undefined
        ? 'a polygon'
        : obj.polyline !== undefined
          ? 'a polyline'
          : obj.text !== undefined
            ? 'text'
            : null;
  if (shape !== null)
    problems.warn(
      'TW1066',
      at,
      `Object ${obj.id} is ${shape}; only its position is used.`,
      'Use a point or a one-tile rectangle.',
    );
  else if (obj.gid === undefined && (obj.width > map.tw || obj.height > map.th))
    problems.warn(
      'TW1066',
      at,
      `Object ${obj.id} covers more than one tile; the entity goes on its top-left tile (${x}, ${y}).`,
      'Use a point or a one-tile rectangle.',
    );
  if (obj.rotation !== 0)
    problems.warn(
      'TW1066',
      at,
      `Object ${obj.id} is rotated; the rotation is dropped.`,
      'Set its rotation to 0 in Tiled.',
    );
  let id = obj.name === '' ? `${slug(type)}_${obj.id}` : slug(obj.name);
  if (obj.name !== '' && id !== obj.name)
    problems.warn(
      'TW1066',
      `${at}/name`,
      `Object name '${obj.name}' becomes entity ID '${id}'.`,
      'Use lowercase letters, digits, _ or - in object names.',
    );
  for (let n = 2; ids.has(id); n++) id = `${slug(obj.name === '' ? type : obj.name)}_${n}`;
  ids.add(id);
  return PlacedEntitySchema.parse({ id, type, x, y, floor, props: propsOf(obj.properties) });
}

/**
 * Converts an orthogonal Tiled map (.tmj) and its tilesets to a Flagstone
 * map and tilesets (docs/03-content-and-maps.md). Layer
 * names choose floor and pass (`f1/sorted/walls`); object classes become
 * entity types. Anything that cannot be converted is a warning, never lost
 * silently; anything that makes the result wrong is an error.
 */
export function importTiled(input: TiledImportInput): TiledImportResult {
  const problems = new Problems(input.mapFile);
  const fail = (): TiledImportResult => ({ map: null, tilesets: [], images: [], problems: problems.list });
  const parsed = TiledMapSchema.safeParse(input.map);
  if (!parsed.success) {
    problems.error(
      'TW1060',
      '/',
      `This is not a Tiled map: ${formatZod(parsed.error)}.`,
      'Save the map from Tiled as JSON (.tmj).',
    );
    return fail();
  }
  const tmj = parsed.data;
  if (tmj.orientation !== 'orthogonal')
    problems.error(
      'TW1061',
      '/orientation',
      `The map is ${tmj.orientation}; only orthogonal maps are supported.`,
      'Make an orthogonal map in Tiled.',
    );
  if (tmj.infinite)
    problems.error(
      'TW1061',
      '/infinite',
      'The map is infinite; maps need a fixed size.',
      'Turn off "Infinite" in Tiled (Map > Map Properties) and save again.',
    );
  if (tmj.tilewidth !== input.tileSize || tmj.tileheight !== input.tileSize)
    problems.error(
      'TW1061',
      '/tilewidth',
      `The map uses ${tmj.tilewidth}x${tmj.tileheight} tiles; the game uses ${input.tileSize}x${input.tileSize}.`,
      `Use ${input.tileSize} px tiles in Tiled, or change tileSize in flagstone.config.ts.`,
    );
  if (tmj.width > 4096 || tmj.height > 4096)
    problems.error(
      'TW1061',
      '/width',
      `The map is ${tmj.width}x${tmj.height}; the most is 4096x4096.`,
      'Split it into several maps joined by portals.',
    );
  const { tilesets, images } = importTilesets(input, tmj.tilesets, problems);
  if (problems.failed) return fail();

  // Global IDs: Tiled's (with gaps and flip flags) -> Flagstone's (back to back from 1).
  const byTiledFirst = [...tilesets].sort((a, b) => b.tiledFirst - a.tiledFirst);
  const convert = (gid: number): number | null => {
    if (gid === 0) return 0;
    const t = byTiledFirst.find((s) => gid >= s.tiledFirst);
    if (t === undefined || gid - t.tiledFirst >= t.def.count) return null;
    return t.first + (gid - t.tiledFirst);
  };

  const flat = flatten(tmj.layers, '', '/layers', problems);
  const layers: { id: string; pass: LayerPass }[] = [];
  const floors = new Set<number>();
  const chunks = new Map<string, ChunkData>();
  const entities: PlacedEntity[] = [];
  const ids = new Set<string>();
  const filled = new Set<string>();
  for (const f of flat) {
    const l = f.layer;
    if (l.type === 'imagelayer') {
      problems.warn(
        'TW1063',
        f.at,
        `Image layer '${f.name}' is dropped; maps are made of tiles.`,
        'Cut the image into a tileset and paint it on a tile layer.',
      );
      continue;
    }
    layerLooks(f, problems);
    const name = parseLayerName(f.name, `${f.at}/name`, problems);
    floors.add(name.floor);
    if (l.type === 'objectgroup') {
      l.objects.forEach((obj, i) => {
        const e = placeObject(
          obj,
          name.floor,
          `${f.at}/objects/${i}`,
          { width: tmj.width, height: tmj.height, tw: tmj.tilewidth, th: tmj.tileheight },
          ids,
          problems,
        );
        if (e !== null) entities.push(e);
      });
      continue;
    }
    if (l.type !== 'tilelayer') continue;
    const existing = layers.find((x) => x.id === name.id);
    if (existing === undefined) layers.push({ id: name.id, pass: name.pass });
    else if (existing.pass !== name.pass)
      problems.warn(
        'TW1067',
        `${f.at}/name`,
        `Layer '${name.id}' is ${existing.pass} on another floor and ${name.pass} here; it stays ${existing.pass} (a layer has one pass on every floor).`,
        `Give the layers different names, e.g. f${name.floor}/${name.pass}/${name.id}_${name.pass}.`,
      );
    const key = `${name.floor}/${name.id}`;
    if (filled.has(key))
      problems.warn(
        'TW1067',
        `${f.at}/name`,
        `Two tile layers become layer '${name.id}' on floor ${name.floor}; their tiles are merged (the later layer wins).`,
        'Give each Tiled layer its own name.',
      );
    filled.add(key);
    const data = decodeData(l, f.at, problems);
    if (data === null) continue;
    let flipped = 0;
    let bad = 0;
    for (let i = 0; i < Math.min(data.length, l.width * l.height); i++) {
      const raw = data[i] ?? 0;
      if ((raw & FLIP_FLAGS) >>> 0 !== 0) flipped++;
      const gid = convert((raw & ~FLIP_FLAGS) >>> 0);
      if (gid === null) {
        bad++;
        continue;
      }
      if (gid === 0) continue;
      const x = i % l.width;
      const y = Math.floor(i / l.width);
      if (x >= tmj.width || y >= tmj.height) continue;
      const ck = chunkKey(name.floor, Math.floor(x / CHUNK_SIZE), Math.floor(y / CHUNK_SIZE));
      let chunk = chunks.get(ck);
      if (chunk === undefined) {
        chunk = new Map();
        chunks.set(ck, chunk);
      }
      let cells = chunk.get(name.id);
      if (cells === undefined) {
        cells = new Array<number>(CHUNK_SIZE * CHUNK_SIZE).fill(0);
        chunk.set(name.id, cells);
      }
      cells[(y % CHUNK_SIZE) * CHUNK_SIZE + (x % CHUNK_SIZE)] = gid;
    }
    if (flipped > 0)
      problems.warn(
        'TW1064',
        `${f.at}/data`,
        `${flipped} tile(s) on layer '${f.name}' are flipped or rotated; they are imported unflipped.`,
        'Add flipped versions of those tiles to the tileset image and paint with them.',
      );
    if (bad > 0)
      problems.error(
        'TW1068',
        `${f.at}/data`,
        `${bad} tile(s) on layer '${f.name}' refer to no tileset of the map.`,
        'Open the map in Tiled and fix or remove the broken tiles (they show as red crosses).',
      );
  }
  if (layers.length === 0) layers.push({ id: 'ground', pass: 'ground' });
  if (floors.size === 0) floors.add(0);
  if (problems.failed) return fail();

  const meta = MapFileSchema.safeParse({
    width: tmj.width,
    height: tmj.height,
    floors: [...floors].sort((a, b) => a - b),
    tilesets: tilesets.map((t) => t.def.id),
    layers,
    properties: propsOf(tmj.properties),
  });
  if (!meta.success) {
    problems.error(
      'TW1061',
      '/',
      `The converted map is not valid: ${formatZod(meta.error)}.`,
      'Check floor numbers (-16 to 16) and the map size.',
    );
    return fail();
  }
  return {
    map: {
      id: `${input.gameId}:${input.mapName}` as MapId,
      dir: `content/maps/${input.mapName}`,
      meta: meta.data,
      chunks,
      entities,
    },
    tilesets: tilesets.map((t) => t.def),
    images,
    problems: problems.list,
  };
}
