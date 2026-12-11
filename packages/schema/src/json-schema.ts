import { z } from 'zod';
import { GameConfigSchema } from './config.ts';
import {
  ChunkFileSchema,
  CORE_ENTITY_TYPES,
  MapFileSchema,
  PlacedEntitySchema,
  PrefabFileSchema,
  SpriteFileSchema,
  TilesetFileSchema,
} from './content.ts';
import { refType } from './refs.ts';

/** One JSON Schema for a file format, with the files it describes. */
export interface JsonSchemaFile {
  /** File name, such as `sprite.schema.json` or `content/items.schema.json`. */
  readonly name: string;
  /** Which files the schema describes. */
  readonly describes: string;
  readonly schema: Record<string, unknown>;
}

/** What a game adds to the core formats: its modules' types and configs. */
export interface GameSchemaInput {
  /** Module content types by folder name (`content/<type>/`). */
  readonly contentTypes?: Readonly<Record<string, z.ZodType>>;
  /** Placed entity types of the modules (core types are always included). */
  readonly entityTypes?: Readonly<Record<string, z.ZodType>>;
  /** Config schemas of the enabled modules, by module ID. */
  readonly moduleConfigs?: Readonly<Record<string, z.ZodType>>;
}

const io = { io: 'input' as const, unrepresentable: 'any' as const };

const FUNCTION_DEFAULT = '(function)';

/** JSON Schema keyword on string fields that hold a content ID: the content type (`items`, `sprites`, `scripts`, ...). */
export const REF_KEYWORD = 'x-flagstone-ref';

/** Drops `default: "(function)"` markers left by function defaults. */
function dropFunctionDefaults(value: unknown): void {
  if (Array.isArray(value)) {
    for (const v of value) dropFunctionDefaults(v);
    return;
  }
  if (typeof value !== 'object' || value === null) return;
  const record = value as Record<string, unknown>;
  if (record.default === FUNCTION_DEFAULT) delete record.default;
  for (const v of Object.values(record)) dropFunctionDefaults(v);
}

/**
 * Converts with zod. Module configs may default to functions (an XP curve,
 * a damage formula), which zod 4.6 cannot serialise: it crashes on them. A
 * `toJSON` on Function.prototype, present only during this synchronous
 * call, turns them into markers that are then removed.
 */
export function toJsonSchema(schema: z.ZodType): Record<string, unknown> {
  const proto = Function.prototype as { toJSON?: () => string };
  const had = Object.hasOwn(proto, 'toJSON');
  if (!had) Object.defineProperty(proto, 'toJSON', { value: () => FUNCTION_DEFAULT, configurable: true });
  try {
    const json = z.toJSONSchema(schema, {
      ...io,
      // References (`ref('items')`) carry what they point at, so editors can offer pickers.
      override: (ctx) => {
        const type = refType(ctx.zodSchema as unknown as z.ZodType);
        if (type !== undefined) ctx.jsonSchema[REF_KEYWORD] = type;
      },
    }) as Record<string, unknown>;
    dropFunctionDefaults(json);
    return json;
  } finally {
    if (!had) delete proto.toJSON;
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** One placed entity per type, so editors check each type's props. */
function entitiesSchema(types: Readonly<Record<string, z.ZodType>>): z.ZodType {
  const names = Object.keys(types).sort();
  const variants = names.map((name) =>
    PlacedEntitySchema.extend({ type: z.literal(name), props: (types[name] ?? z.unknown()).optional() }),
  );
  const [first, ...rest] = variants;
  if (first === undefined) return z.array(PlacedEntitySchema);
  return z.array(z.discriminatedUnion('type', [first, ...rest]));
}

/**
 * A module content file holds one object (its ID comes from the file name)
 * or an array of objects with `id`. Both may carry `$schema`.
 */
function contentFileSchema(type: string, schema: z.ZodType): Record<string, unknown> {
  const one = toJsonSchema(schema);
  delete one.$schema;
  const extra = { $schema: { type: 'string' }, id: { type: 'string' } };
  const props = isRecord(one.properties) ? one.properties : undefined;
  const item = props === undefined ? one : { ...one, properties: { ...props, ...extra } };
  const listed =
    props === undefined
      ? { allOf: [one, { type: 'object', required: ['id'] }] }
      : { ...item, required: [...(Array.isArray(one.required) ? one.required : []), 'id'] };
  return {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    title: `content/${type}`,
    anyOf: [item, { type: 'array', items: listed }],
  };
}

/** JSON Schemas for every core file format and, given a game's modules, theirs too. */
export function gameJsonSchemas(game: GameSchemaInput = {}): JsonSchemaFile[] {
  const entityTypes = { ...CORE_ENTITY_TYPES, ...game.entityTypes };
  const files: JsonSchemaFile[] = [
    {
      name: 'config.schema.json',
      describes: 'flagstone.config.ts (the object given to defineGame)',
      schema: toJsonSchema(GameConfigSchema),
    },
    {
      name: 'tileset.schema.json',
      describes: 'content/tilesets/<name>.tileset.json',
      schema: toJsonSchema(TilesetFileSchema),
    },
    {
      name: 'sprite.schema.json',
      describes: 'content/sprites/<name>.sprite.json',
      schema: toJsonSchema(SpriteFileSchema),
    },
    {
      name: 'prefab.schema.json',
      describes: 'content/prefabs/<name>.prefab.json',
      schema: toJsonSchema(PrefabFileSchema),
    },
    { name: 'map.schema.json', describes: 'content/maps/<name>/map.json', schema: toJsonSchema(MapFileSchema) },
    {
      name: 'chunk.schema.json',
      describes: 'content/maps/<name>/chunks/<floor>/<cx>_<cy>.json',
      schema: toJsonSchema(ChunkFileSchema),
    },
    {
      name: 'entities.schema.json',
      describes: `content/maps/<name>/entities.json (types: ${Object.keys(entityTypes).sort().join(', ')})`,
      schema: toJsonSchema(entitiesSchema(entityTypes)),
    },
  ];
  for (const [type, schema] of Object.entries(game.contentTypes ?? {}).sort(([a], [b]) => a.localeCompare(b)))
    files.push({
      name: `content/${type}.schema.json`,
      describes: `content/${type}/<name>.json (one object, or an array of objects with id)`,
      schema: contentFileSchema(type, schema),
    });
  for (const [id, schema] of Object.entries(game.moduleConfigs ?? {}).sort(([a], [b]) => a.localeCompare(b)))
    files.push({
      name: `modules/${id}.config.schema.json`,
      describes: `the config of module '${id}' in flagstone.config.ts ([module, config])`,
      schema: toJsonSchema(schema),
    });
  return files;
}

/** JSON Schemas for every core file format, by file name. */
export function jsonSchemas(): Record<string, unknown> {
  return Object.fromEntries(gameJsonSchemas().map((f) => [f.name, f.schema]));
}
