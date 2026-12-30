import { z } from 'zod';
import type { EntityTypeRegistry } from './check.ts';
import {
  CHUNK_SIZE,
  CORE_ENTITY_TYPES,
  MapFileSchema,
  PlacedEntitySchema,
  PrefabFileSchema,
  SpriteFileSchema,
  TilesetFileSchema,
} from './content.ts';
import type { MapId, SpriteId, TilesetId } from './ids.ts';
import { joinPath } from './paths.ts';
import { type Problem, unknownRefFix } from './problems.ts';
import { type ContentEntry, chunkFilePath, getTile, gidLimit, type MapDef, type Project, setTile } from './project.ts';
import { mapFiles } from './serialize.ts';

/**
 * Edit operations (06-editor.md). Every change to project content, from
 * the CLI map tools now and the editor later, is one of these. Each has an
 * inverse, which is how undo works.
 */
const MapIdField = z.string().min(1);
const CellSchema = z.strictObject({
  x: z.number().int().min(0),
  y: z.number().int().min(0),
  tile: z.number().int().min(0),
});
/** Core kinds, or a module content type (`items`, `npcs`, ...: a folder name under `content/`). */
const ContentTypeSchema = z.string().regex(/^[a-z0-9_-]+$/);
const CORE_KINDS = new Set(['tilesets', 'sprites', 'maps', 'prefabs']);

/** The value of `putContent` for a map: its map.json, and optionally entities and chunks (`floor/cx_cy` -> layer -> 1024 IDs). */
export const MapSnapshotSchema = z.strictObject({
  map: MapFileSchema,
  entities: z.array(PlacedEntitySchema).default([]),
  chunks: z
    .record(
      z.string().regex(/^-?\d+\/\d+_\d+$/),
      z.record(z.string(), z.array(z.number().int().min(0)).length(CHUNK_SIZE * CHUNK_SIZE)),
    )
    .default({}),
});
export type MapSnapshot = z.input<typeof MapSnapshotSchema>;

/**
 * One change to a project: tiles, placed entities, content or map settings. The map tools and the
 * editor edit through these.
 */
export const EditOpSchema = z.discriminatedUnion('op', [
  z.strictObject({
    op: z.literal('setTiles'),
    mapId: MapIdField,
    floor: z.number().int(),
    layer: z.string(),
    cells: z.array(CellSchema),
  }),
  z.strictObject({
    op: z.literal('addEntity'),
    mapId: MapIdField,
    entity: PlacedEntitySchema,
    index: z.number().int().min(0).optional(),
  }),
  z.strictObject({
    op: z.literal('updateEntity'),
    mapId: MapIdField,
    id: z.string(),
    patch: z.strictObject({
      type: z.string().optional(),
      x: z.number().int().min(0).optional(),
      y: z.number().int().min(0).optional(),
      floor: z.number().int().optional(),
      props: z.record(z.string(), z.unknown()).optional(),
    }),
  }),
  z.strictObject({ op: z.literal('removeEntity'), mapId: MapIdField, id: z.string() }),
  z.strictObject({
    op: z.literal('putContent'),
    type: ContentTypeSchema,
    id: z.string(),
    value: z.unknown(),
    /**
     * Module content only, for a new object: put it into this existing
     * array file at this index (how removing an object from an array file
     * is undone). Without it a new object gets `content/<type>/<name>.json`.
     */
    into: z.strictObject({ file: z.string(), index: z.number().int().min(0) }).optional(),
  }),
  z.strictObject({ op: z.literal('removeContent'), type: ContentTypeSchema, id: z.string() }),
  // The patch is checked once merged into map.json (MapFileSchema is strict). Not `MapFileSchema.partial()`:
  // its defaults would fill in fields the patch leaves out (floors, persistence, ...).
  z.strictObject({ op: z.literal('setMapProps'), mapId: MapIdField, patch: z.record(z.string(), z.unknown()) }),
]);
export type EditOp = z.input<typeof EditOpSchema>;
type ParsedOp = z.output<typeof EditOpSchema>;

/**
 * What applying operations gave. Applied: the operations that undo it and the files it touched.
 * Refused: why, with nothing changed.
 */
export type ApplyResult =
  | { readonly ok: true; readonly inverse: EditOp[]; readonly touched: string[] }
  | { readonly ok: false; readonly problems: Problem[] };

const fail = (code: string, path: string, message: string, fix: string): ApplyResult => ({
  ok: false,
  problems: [{ code, severity: 'error', path, message, fix }],
});

/** What the enabled modules add, so that operations on it can be checked. */
export interface ApplyOptions {
  readonly entityTypes?: EntityTypeRegistry;
  /** Module content types by folder name; `putContent` / `removeContent` accept these too. */
  readonly contentTypes?: Readonly<Record<string, z.ZodType>>;
}

/**
 * Applies operations in order. If one is invalid, the ones already applied
 * are undone and nothing changes. Returns the inverse operations (apply
 * them to undo) and the project files that need writing.
 */
export function applyOps(project: Project, ops: readonly EditOp[], options: ApplyOptions = {}): ApplyResult {
  const inverses: EditOp[][] = [];
  const touched = new Set<string>();
  for (let i = 0; i < ops.length; i++) {
    const parsed = EditOpSchema.safeParse(ops[i]);
    const result = parsed.success
      ? applyOne(project, parsed.data, options)
      : fail(
          'TW1040',
          `/${i}/${parsed.error.issues[0]?.path.join('/') ?? ''}`,
          `Invalid edit operation: ${parsed.error.issues[0]?.message ?? ''}`,
          'See the operation formats in docs/06-editor.md.',
        );
    if (!result.ok) {
      for (const inv of inverses.reverse()) applyOps(project, inv, options);
      return {
        ok: false,
        problems: result.problems.map((p) => ({ ...p, path: p.path.startsWith(`/${i}`) ? p.path : `/${i}${p.path}` })),
      };
    }
    inverses.push(result.inverse);
    for (const t of result.touched) touched.add(t);
  }
  return { ok: true, inverse: inverses.reverse().flat(), touched: [...touched].sort() };
}

function findMap(project: Project, mapId: string): MapDef | ApplyResult {
  const map = project.maps.get(mapId);
  return map ?? fail('TW1041', '/mapId', `Unknown map '${mapId}'.`, unknownRefFix('map', mapId, project.maps.keys()));
}

function contentName(project: Project, id: string): string | ApplyResult {
  const m = /^([a-z0-9_-]+):([a-z0-9_-]+)$/.exec(id);
  if (m === null || m[1] !== project.config.id) {
    return fail(
      'TW1013',
      '/id',
      `'${id}' is not an ID in this game's namespace.`,
      `Use ${project.config.id}:<name>, with <name> in lowercase letters, digits, _ or -.`,
    );
  }
  return m[2] ?? '';
}

function checkEntity(
  map: MapDef,
  e: z.output<typeof PlacedEntitySchema>,
  types: EntityTypeRegistry,
): ApplyResult | null {
  const schema = Object.hasOwn(types, e.type) ? types[e.type] : undefined;
  if (schema === undefined)
    return fail(
      'TW1017',
      '/entity/type',
      `Unknown entity type '${e.type}'.`,
      unknownRefFix('entity type', e.type, Object.keys(types)),
    );
  const props = schema.safeParse(e.props);
  if (!props.success)
    return fail(
      'TW1018',
      '/entity/props',
      `${e.type}: ${props.error.issues[0]?.message ?? 'invalid props'}`,
      `See the ${e.type} props in docs/03-content-and-maps.md.`,
    );
  if (e.x >= map.meta.width || e.y >= map.meta.height || !map.meta.floors.includes(e.floor)) {
    return fail(
      'TW1019',
      '/entity',
      `(${e.x}, ${e.y}) floor ${e.floor} is outside map '${map.id}'.`,
      `Use x below ${map.meta.width}, y below ${map.meta.height}, floors ${map.meta.floors.join(', ')}.`,
    );
  }
  return null;
}

function applyOne(project: Project, op: ParsedOp, options: ApplyOptions): ApplyResult {
  const types = options.entityTypes ?? CORE_ENTITY_TYPES;
  switch (op.op) {
    case 'setTiles': {
      const map = findMap(project, op.mapId);
      if ('ok' in map) return map;
      if (!map.meta.floors.includes(op.floor))
        return fail(
          'TW1016',
          '/floor',
          `Map '${map.id}' has no floor ${op.floor}.`,
          `Use one of: ${map.meta.floors.join(', ')}.`,
        );
      if (!map.meta.layers.some((l) => l.id === op.layer))
        return fail(
          'TW1025',
          '/layer',
          `Map '${map.id}' has no layer '${op.layer}'.`,
          unknownRefFix(
            'layer',
            op.layer,
            map.meta.layers.map((l) => l.id),
          ),
        );
      const limit = gidLimit(project, map.meta.tilesets);
      for (const [i, c] of op.cells.entries()) {
        if (c.x >= map.meta.width || c.y >= map.meta.height)
          return fail(
            'TW1016',
            `/cells/${i}`,
            `(${c.x}, ${c.y}) is outside the ${map.meta.width}x${map.meta.height} map.`,
            'Keep cells inside the map.',
          );
        if (c.tile >= limit)
          return fail(
            'TW1004',
            `/cells/${i}/tile`,
            `Tile ID ${c.tile} is beyond the map's tilesets (1-${limit - 1}; 0 is empty).`,
            'Use a tile ID from the listed tilesets.',
          );
      }
      const before = op.cells.map((c) => ({ x: c.x, y: c.y, tile: getTile(map, op.floor, op.layer, c.x, c.y) }));
      const touched = new Set<string>();
      for (const c of op.cells) {
        setTile(map, op.floor, op.layer, c.x, c.y, c.tile);
        touched.add(chunkFilePath(map, op.floor, Math.floor(c.x / CHUNK_SIZE), Math.floor(c.y / CHUNK_SIZE)));
      }
      return {
        ok: true,
        inverse: [{ op: 'setTiles', mapId: op.mapId, floor: op.floor, layer: op.layer, cells: before.reverse() }],
        touched: [...touched],
      };
    }
    case 'addEntity': {
      const map = findMap(project, op.mapId);
      if ('ok' in map) return map;
      if (map.entities.some((e) => e.id === op.entity.id))
        return fail(
          'TW1022',
          '/entity/id',
          `Entity '${op.entity.id}' already exists on '${map.id}'.`,
          'Pick another ID.',
        );
      const bad = checkEntity(map, op.entity, types);
      if (bad !== null) return bad;
      const index = Math.min(op.index ?? map.entities.length, map.entities.length);
      map.entities.splice(index, 0, op.entity);
      return {
        ok: true,
        inverse: [{ op: 'removeEntity', mapId: op.mapId, id: op.entity.id }],
        touched: [`${map.dir}/entities.json`],
      };
    }
    case 'updateEntity': {
      const map = findMap(project, op.mapId);
      if ('ok' in map) return map;
      const index = map.entities.findIndex((e) => e.id === op.id);
      const current = map.entities[index];
      if (current === undefined)
        return fail(
          'TW1042',
          '/id',
          `No entity '${op.id}' on '${map.id}'.`,
          unknownRefFix(
            'entity',
            op.id,
            map.entities.map((e) => e.id),
          ),
        );
      const next = { ...current, ...Object.fromEntries(Object.entries(op.patch).filter(([, v]) => v !== undefined)) };
      const bad = checkEntity(map, next, types);
      if (bad !== null) return bad;
      const old = Object.fromEntries(Object.keys(op.patch).map((k) => [k, current[k as keyof typeof current]]));
      map.entities[index] = next;
      return {
        ok: true,
        inverse: [{ op: 'updateEntity', mapId: op.mapId, id: op.id, patch: old }],
        touched: [`${map.dir}/entities.json`],
      };
    }
    case 'removeEntity': {
      const map = findMap(project, op.mapId);
      if ('ok' in map) return map;
      const index = map.entities.findIndex((e) => e.id === op.id);
      const current = map.entities[index];
      if (current === undefined)
        return fail(
          'TW1042',
          '/id',
          `No entity '${op.id}' on '${map.id}'.`,
          unknownRefFix(
            'entity',
            op.id,
            map.entities.map((e) => e.id),
          ),
        );
      map.entities.splice(index, 1);
      return {
        ok: true,
        inverse: [{ op: 'addEntity', mapId: op.mapId, entity: current, index }],
        touched: [`${map.dir}/entities.json`],
      };
    }
    case 'setMapProps': {
      const map = findMap(project, op.mapId);
      if ('ok' in map) return map;
      const patch = Object.fromEntries(Object.entries(op.patch).filter(([, v]) => v !== undefined));
      const next = MapFileSchema.safeParse({ ...map.meta, ...patch });
      if (!next.success)
        return fail(
          'TW1001',
          `/patch/${next.error.issues[0]?.path.join('/') ?? ''}`,
          next.error.issues[0]?.message ?? 'Invalid map properties.',
          'See map.json in docs/03-content-and-maps.md.',
        );
      const n = next.data;
      const keepsGids = map.meta.tilesets.every((id, i) => n.tilesets[i] === id);
      const hasTiles = [...map.chunks.values()].some((c) =>
        [...c.values()].some((cells) => cells.some((t) => t !== 0)),
      );
      if (!keepsGids && hasTiles)
        return fail(
          'TW1045',
          '/patch/tilesets',
          'Reordering or removing tilesets would change every tile ID on this map.',
          'Only append tilesets to a map that has tiles.',
        );
      for (const [key, chunk] of map.chunks) {
        const [floorText, rest] = key.split('/');
        const [cx, cy] = (rest ?? '0_0').split('_').map(Number);
        const floor = Number(floorText);
        const used = [...chunk.values()].some((cells) => cells.some((t) => t !== 0));
        if (!used) continue;
        if (!n.floors.includes(floor))
          return fail('TW1044', '/patch/floors', `Floor ${floor} still has tiles.`, 'Clear the floor first.');
        if ((cx ?? 0) * CHUNK_SIZE >= n.width || (cy ?? 0) * CHUNK_SIZE >= n.height)
          return fail(
            'TW1044',
            '/patch',
            'Shrinking the map would drop tiles.',
            'Clear the tiles outside the new size first.',
          );
      }
      if (map.entities.some((e) => e.x >= n.width || e.y >= n.height || !n.floors.includes(e.floor))) {
        return fail('TW1044', '/patch', 'Placed entities would end up outside the map.', 'Move or remove them first.');
      }
      const old = Object.fromEntries(Object.keys(patch).map((k) => [k, map.meta[k as keyof typeof map.meta]]));
      map.meta = n;
      return {
        ok: true,
        inverse: [{ op: 'setMapProps', mapId: op.mapId, patch: old }],
        touched: [`${map.dir}/map.json`],
      };
    }
    case 'putContent':
      return CORE_KINDS.has(op.type)
        ? putContent(project, op.type as CoreKind, op.id, op.value)
        : putModuleContent(project, op.type, op.id, op.value, op.into, options);
    case 'removeContent':
      return CORE_KINDS.has(op.type)
        ? removeContent(project, op.type as CoreKind, op.id)
        : removeModuleContent(project, op.type, op.id, options);
  }
}

function putContent(project: Project, type: CoreKind, id: string, value: unknown): ApplyResult {
  const name = contentName(project, id);
  if (typeof name !== 'string') return name;
  const bad = (error: z.ZodError): ApplyResult =>
    fail(
      'TW1001',
      `/value/${error.issues[0]?.path.join('/') ?? ''}`,
      error.issues[0]?.message ?? 'Invalid value.',
      `See the ${type} format in docs/03-content-and-maps.md.`,
    );
  switch (type) {
    case 'tilesets': {
      const parsed = TilesetFileSchema.safeParse(value);
      if (!parsed.success) return bad(parsed.error);
      const file = `content/tilesets/${name}.tileset.json`;
      const old = project.tilesets.get(id);
      const imagePath = joinPath('content/tilesets', parsed.data.image) ?? parsed.data.image;
      project.tilesets.set(id, { ...parsed.data, id: id as TilesetId, file, imagePath });
      return {
        ok: true,
        inverse: [
          old === undefined ? { op: 'removeContent', type, id } : { op: 'putContent', type, id, value: strip(old) },
        ],
        touched: [file],
      };
    }
    case 'sprites': {
      const parsed = SpriteFileSchema.safeParse(value);
      if (!parsed.success) return bad(parsed.error);
      const file = `content/sprites/${name}.sprite.json`;
      const old = project.sprites.get(id);
      const imagePath = joinPath('content/sprites', parsed.data.image) ?? parsed.data.image;
      project.sprites.set(id, { ...parsed.data, id: id as SpriteId, file, imagePath });
      return {
        ok: true,
        inverse: [
          old === undefined ? { op: 'removeContent', type, id } : { op: 'putContent', type, id, value: strip(old) },
        ],
        touched: [file],
      };
    }
    case 'prefabs': {
      const parsed = PrefabFileSchema.safeParse(value);
      if (!parsed.success) return bad(parsed.error);
      const file = `content/prefabs/${name}.prefab.json`;
      const old = project.prefabs.get(id);
      project.prefabs.set(id, { ...parsed.data, id, file });
      return {
        ok: true,
        inverse: [
          old === undefined ? { op: 'removeContent', type, id } : { op: 'putContent', type, id, value: strip(old) },
        ],
        touched: [file],
      };
    }
    case 'maps': {
      if (project.maps.has(id))
        return fail('TW1046', '/id', `Map '${id}' already exists.`, 'Change it with setMapProps, or remove it first.');
      const parsed = MapSnapshotSchema.safeParse(value);
      if (!parsed.success) return bad(parsed.error);
      const map: MapDef = {
        id: id as MapId,
        dir: `content/maps/${name}`,
        meta: parsed.data.map,
        chunks: new Map(),
        entities: [...parsed.data.entities],
      };
      for (const [key, layers] of Object.entries(parsed.data.chunks))
        map.chunks.set(key, new Map(Object.entries(layers).map(([l, cells]) => [l, [...cells]])));
      project.maps.set(id, map);
      return { ok: true, inverse: [{ op: 'removeContent', type, id }], touched: mapFiles(map) };
    }
  }
}

function removeContent(project: Project, type: CoreKind, id: string): ApplyResult {
  switch (type) {
    case 'tilesets': {
      const old = project.tilesets.get(id);
      if (old === undefined)
        return fail('TW1042', '/id', `No tileset '${id}'.`, unknownRefFix('tileset', id, project.tilesets.keys()));
      const users = [...project.maps.values()]
        .filter((m) => m.meta.tilesets.includes(id as TilesetId))
        .map((m) => m.id);
      if (users.length > 0)
        return fail(
          'TW1043',
          '/id',
          `Tileset '${id}' is used by ${users.join(', ')}.`,
          'Remove it from those maps first.',
        );
      project.tilesets.delete(id);
      return { ok: true, inverse: [{ op: 'putContent', type, id, value: strip(old) }], touched: [old.file] };
    }
    case 'sprites': {
      const old = project.sprites.get(id);
      if (old === undefined)
        return fail('TW1042', '/id', `No sprite '${id}'.`, unknownRefFix('sprite', id, project.sprites.keys()));
      if (project.config.player.sprite === id)
        return fail(
          'TW1043',
          '/id',
          `Sprite '${id}' is the player sprite.`,
          'Change player.sprite in the config first.',
        );
      project.sprites.delete(id);
      return { ok: true, inverse: [{ op: 'putContent', type, id, value: strip(old) }], touched: [old.file] };
    }
    case 'prefabs': {
      const old = project.prefabs.get(id);
      if (old === undefined)
        return fail('TW1042', '/id', `No prefab '${id}'.`, unknownRefFix('prefab', id, project.prefabs.keys()));
      project.prefabs.delete(id);
      return { ok: true, inverse: [{ op: 'putContent', type, id, value: strip(old) }], touched: [old.file] };
    }
    case 'maps': {
      const old = project.maps.get(id);
      if (old === undefined)
        return fail('TW1042', '/id', `No map '${id}'.`, unknownRefFix('map', id, project.maps.keys()));
      const files = mapFiles(old);
      project.maps.delete(id);
      const chunks = Object.fromEntries([...old.chunks].map(([key, layers]) => [key, Object.fromEntries(layers)]));
      return {
        ok: true,
        inverse: [{ op: 'putContent', type, id, value: { map: old.meta, entities: old.entities, chunks } }],
        touched: files,
      };
    }
  }
}

type CoreKind = 'tilesets' | 'sprites' | 'maps' | 'prefabs';

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function moduleSchema(type: string, options: ApplyOptions): z.ZodType | ApplyResult {
  // Own keys only: `__proto__` from a client must not find Object.prototype.
  const types = options.contentTypes;
  const schema = types !== undefined && Object.hasOwn(types, type) ? types[type] : undefined;
  if (schema !== undefined) return schema;
  const known = ['tilesets', 'sprites', 'maps', 'prefabs', ...Object.keys(options.contentTypes ?? {})];
  return fail('TW1049', '/type', `Unknown content type '${type}'.`, unknownRefFix('content type', type, known));
}

/** The object at `path` (`/` or `/<index>`) of a content file, as its index in an array file, or null for a one-object file. */
const arrayIndex = (path: string): number | null => (path === '/' || path === '' ? null : Number(path.slice(1)));

/**
 * An array file can be rewritten only when every object in it loaded:
 * otherwise writing it from the project would drop the broken ones.
 */
function arrayFileIntact(project: Project, file: string): ApplyResult | null {
  if (!project.broken.has(`file:${file}`)) return null;
  return fail(
    'TW1038',
    '/id',
    `${file} has objects that did not load, so it cannot be rewritten.`,
    'Fix the problems `flagstone validate` reports in that file first.',
  );
}

function putModuleContent(
  project: Project,
  type: string,
  id: string,
  value: unknown,
  into: { file: string; index: number } | undefined,
  options: ApplyOptions,
): ApplyResult {
  const schema = moduleSchema(type, options);
  if (!(schema instanceof z.ZodType)) return schema;
  if (!isRecord(value))
    return fail('TW1001', '/value', `A ${type} object must be a JSON object.`, `See the '${type}' format.`);
  const { id: _id, $schema, ...body } = value;
  const parsed = schema.safeParse(body);
  if (!parsed.success)
    return fail(
      'TW1001',
      `/value/${parsed.error.issues[0]?.path.map(String).join('/') ?? ''}`.replace(/\/$/, ''),
      parsed.error.issues[0]?.message ?? 'Invalid value.',
      `Change the value to match the '${type}' format (\`flagstone docs content\`).`,
    );
  const store = project.content.get(type) ?? new Map<string, ContentEntry>();
  const old = store.get(id);
  if (old !== undefined) {
    const index = arrayIndex(old.path);
    if (index !== null) {
      const intact = arrayFileIntact(project, old.file);
      if (intact !== null) return intact;
    }
    // Keep how the file names the object (`id`, `$schema`), replace the rest.
    const kept = isRecord(old.raw)
      ? Object.fromEntries(Object.entries(old.raw).filter(([k]) => k === 'id' || k === '$schema'))
      : {};
    const raw = { ...kept, ...($schema === undefined ? {} : { $schema }), ...body };
    store.set(id, { ...old, value: parsed.data, raw });
    return {
      ok: true,
      inverse: [{ op: 'putContent', type, id, value: old.raw }],
      touched: [old.file],
    };
  }
  if (into !== undefined) {
    const entries = [...store.values()].filter((e) => e.file === into.file);
    if (entries.length === 0)
      return fail('TW1038', '/into/file', `${into.file} is not a ${type} file.`, 'Leave out `into` to create a file.');
    const intact = arrayFileIntact(project, into.file);
    if (intact !== null) return intact;
    if (into.index > entries.length)
      return fail(
        'TW1040',
        '/into/index',
        `Index ${into.index} is past the end of ${into.file}.`,
        'Use a smaller index.',
      );
    for (const e of entries) {
      const i = arrayIndex(e.path) ?? 0;
      if (i >= into.index) store.set(e.id, { ...e, path: `/${i + 1}` });
    }
    const raw = { id: shortId(project, id), ...($schema === undefined ? {} : { $schema }), ...body };
    store.set(id, { id, value: parsed.data, raw, file: into.file, path: `/${into.index}` });
    project.content.set(type, store);
    return { ok: true, inverse: [{ op: 'removeContent', type, id }], touched: [into.file] };
  }
  const name = contentName(project, id);
  if (typeof name !== 'string') return name;
  const file = `content/${type}/${name}.json`;
  if ([...store.values()].some((e) => e.file === file) || project.sources.has(file))
    return fail(
      'TW1046',
      '/id',
      `${file} already exists and does not define '${id}'.`,
      'Pick another name, or edit the objects in that file.',
    );
  store.set(id, {
    id,
    value: parsed.data,
    raw: { ...($schema === undefined ? {} : { $schema }), ...body },
    file,
    path: '/',
  });
  project.content.set(type, store);
  return { ok: true, inverse: [{ op: 'removeContent', type, id }], touched: [file] };
}

function removeModuleContent(project: Project, type: string, id: string, options: ApplyOptions): ApplyResult {
  const schema = moduleSchema(type, options);
  if (!(schema instanceof z.ZodType)) return schema;
  const store = project.content.get(type);
  const old = store?.get(id);
  if (store === undefined || old === undefined)
    return fail('TW1042', '/id', `No ${type} '${id}'.`, unknownRefFix(type, id, store?.keys() ?? []));
  const index = arrayIndex(old.path);
  if (index === null) {
    store.delete(id);
    // The file goes with the object, so putting it back (undo) can make it again.
    project.sources.delete(old.file);
    return { ok: true, inverse: [{ op: 'putContent', type, id, value: old.raw }], touched: [old.file] };
  }
  const intact = arrayFileIntact(project, old.file);
  if (intact !== null) return intact;
  store.delete(id);
  for (const e of [...store.values()]) {
    const i = e.file === old.file ? arrayIndex(e.path) : null;
    if (i !== null && i > index) store.set(e.id, { ...e, path: `/${i - 1}` });
  }
  return {
    ok: true,
    inverse: [{ op: 'putContent', type, id, value: old.raw, into: { file: old.file, index } }],
    touched: [old.file],
  };
}

/** How an array file writes an ID: without the prefix when it is the game's. */
const shortId = (project: Project, id: string): string =>
  id.startsWith(`${project.config.id}:`) ? id.slice(project.config.id.length + 1) : id;

/** A stored definition without the fields the loader adds. */
function strip<T extends { id: unknown; file: unknown }>(def: T): Omit<T, 'id' | 'file' | 'imagePath'> {
  const { id: _id, file: _file, imagePath: _imagePath, ...rest } = def as T & { imagePath?: unknown };
  return rest;
}
