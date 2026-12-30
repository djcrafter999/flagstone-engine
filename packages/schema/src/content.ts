import { z } from 'zod';
import { MapIdSchema, TilesetIdSchema } from './ids.ts';
import { scriptRef } from './refs.ts';

/** Chunk edge in tiles (02-architecture.md). */
export const CHUNK_SIZE = 32;

const schemaRef = { $schema: z.string().optional() };

/** One tile's properties in a tileset (`tiles` is sparse: index -> properties). */
export const TilePropertiesSchema = z.strictObject({
  /** Nobody can step on the tile. */
  blocksMove: z.boolean().default(false).describe('Nobody can step on the tile.'),
  /** The tile blocks line of sight. */
  blocksSight: z.boolean().default(false).describe('The tile blocks line of sight.'),
  /** Movement time multiplier. 1 is normal; 2 takes twice as long. */
  moveCost: z
    .number()
    .positive()
    .max(100)
    .default(1)
    .describe('Movement time multiplier. 1 is normal; 2 takes twice as long.'),
  /** Frames as tile indices in this tileset, each shown for `ms`. */
  animation: z
    .array(z.strictObject({ tile: z.number().int().min(0), ms: z.number().int().positive() }))
    .optional()
    .describe('Frames as tile indices in this tileset, each shown for `ms`.'),
  /** Drawn in the y-sorted pass, anchored at its base tile. */
  tall: z.boolean().default(false).describe('Drawn in the y-sorted pass, anchored at its base tile.'),
  /** Free strings for modules, e.g. `water`, `safe_zone`. */
  tags: z.array(z.string().min(1)).default([]).describe('Free strings for modules, e.g. `water`, `safe_zone`.'),
  /** Values for modules by key (`light`, `particles`); modules declare the keys they own. */
  properties: z
    .record(z.string(), z.unknown())
    .optional()
    .describe('Values for modules by key (`light`, `particles`); modules declare the keys they own.'),
});
export type TileProperties = z.output<typeof TilePropertiesSchema>;

/** `content/tilesets/<name>.tileset.json` defines `<game>:<name>`. */
export const TilesetFileSchema = z.strictObject({
  ...schemaRef,
  /** Image path relative to this file. */
  image: z.string().min(1).describe('Image path relative to this file.'),
  /** Tiles per row in the image. */
  columns: z.number().int().positive().describe('Tiles per row in the image.'),
  /** Number of tiles in the image, counted left to right, top to bottom from 0. */
  count: z
    .number()
    .int()
    .positive()
    .describe('Number of tiles in the image, counted left to right, top to bottom from 0.'),
  /** Pixels around the whole grid. */
  margin: z.number().int().min(0).default(0).describe('Pixels around the whole grid.'),
  /** Pixels between tiles. */
  spacing: z.number().int().min(0).default(0).describe('Pixels between tiles.'),
  /** Properties of individual tiles by index ("4": {...}); tiles not listed are walkable floor. */
  tiles: z
    .record(z.string().regex(/^\d+$/, 'Keys are tile indices, e.g. "4".'), TilePropertiesSchema)
    .default({})
    .describe('Properties of individual tiles by index ("4": {...}); tiles not listed are walkable floor.'),
});
export type TilesetFile = z.output<typeof TilesetFileSchema>;

/** One animation of a sprite. */
export const AnimationSchema = z.strictObject({
  /** Frame indices in the sheet, counted left to right, top to bottom from 0. */
  frames: z
    .array(z.number().int().min(0))
    .min(1)
    .describe('Frame indices in the sheet, counted left to right, top to bottom from 0.'),
  /** Time each frame shows. */
  ms: z.number().int().positive().describe('Time each frame shows.'),
  /** Whether the animation repeats. */
  loop: z.boolean().default(true).describe('Whether the animation repeats.'),
});

/** `content/sprites/<name>.sprite.json`. Animations may have per-direction variants: `walk_north`. */
export const SpriteFileSchema = z.strictObject({
  ...schemaRef,
  /** Image path relative to this file. */
  image: z.string().min(1).describe('Image path relative to this file.'),
  /** Frame width in pixels; frames fill the image in rows. */
  frameWidth: z.number().int().positive().describe('Frame width in pixels; frames fill the image in rows.'),
  /** Frame height in pixels. */
  frameHeight: z.number().int().positive().describe('Frame height in pixels.'),
  /** Point of the frame placed on the tile's bottom centre, as fractions of the frame (default bottom-centre). */
  anchor: z
    .strictObject({ x: z.number().min(0).max(1), y: z.number().min(0).max(1) })
    .default({ x: 0.5, y: 1 })
    .describe(
      "Point of the frame placed on the tile's bottom centre, as fractions of the frame (default bottom-centre).",
    ),
  /** Named animations: idle and walk at least for characters, with optional _north, _south, _east, _west variants. */
  animations: z
    .record(z.string().regex(/^[a-z0-9_]+$/, 'Use lowercase names like walk_north.'), AnimationSchema)
    .describe(
      'Named animations: idle and walk at least for characters, with optional _north, _south, _east, _west variants.',
    ),
});
export type SpriteFile = z.output<typeof SpriteFileSchema>;

/** When a map layer is drawn: under the entities, sorted with them by y, or above them. */
export const LayerPassSchema = z.enum(['ground', 'sorted', 'overhead']);
export type LayerPass = z.output<typeof LayerPassSchema>;

/** `content/maps/<name>/map.json` defines map `<game>:<name>`. */
export const MapFileSchema = z.strictObject({
  ...schemaRef,
  /** Width in tiles. */
  width: z.number().int().positive().max(4096).describe('Width in tiles.'),
  /** Height in tiles. */
  height: z.number().int().positive().max(4096).describe('Height in tiles.'),
  /** Floor numbers; 0 is ground, negatives are underground. */
  floors: z
    .array(z.number().int().min(-16).max(16))
    .min(1)
    .refine((f) => new Set(f).size === f.length, 'Floors must be unique.')
    .default([0])
    .describe('Floor numbers; 0 is ground, negatives are underground.'),
  /** Ordered: tile IDs on the map count through these tilesets (global IDs, 0 = empty). */
  tilesets: z
    .array(TilesetIdSchema)
    .min(1)
    .describe('Ordered: tile IDs on the map count through these tilesets (global IDs, 0 = empty).'),
  /** Draw order on every floor. */
  layers: z
    .array(z.strictObject({ id: z.string().regex(/^[a-z0-9_-]+$/), pass: LayerPassSchema }))
    .min(1)
    .refine((l) => new Set(l.map((x) => x.id)).size === l.length, 'Layer IDs must be unique.')
    .describe('Draw order on every floor.'),
  /** Which running copy of the map a player enters: `shared` (one for everyone) or a policy a module provides (`perParty`, `perPlayer`). */
  instancePolicy: z
    .string()
    .regex(/^[A-Za-z][A-Za-z0-9_-]*$/)
    .default('shared')
    .describe(
      'Which running copy of the map a player enters: `shared` (one for everyone) or a policy a module provides (`perParty`, `perPlayer`).',
    ),
  /** Whether runtime changes to the map's entities and tiles are saved. */
  persistence: z
    .strictObject({ entities: z.boolean().default(false), tiles: z.boolean().default(false) })
    .prefault({})
    .describe("Whether runtime changes to the map's entities and tiles are saved."),
  /** Free values for modules and scripts. */
  properties: z.record(z.string(), z.unknown()).default({}).describe('Free values for modules and scripts.'),
});
export type MapFile = z.output<typeof MapFileSchema>;
/** A map's `map.json` as written, before defaults are filled in. */
export type MapFileInput = z.input<typeof MapFileSchema>;

/** One chunk row: CHUNK_SIZE global tile IDs. */
const RowSchema = z.array(z.number().int().min(0)).length(CHUNK_SIZE);
/** `content/maps/<name>/chunks/<floor>/<cx>_<cy>.json`: per layer, CHUNK_SIZE rows, one per line. */
export const ChunkFileSchema = z.strictObject({
  ...schemaRef,
  /** Per layer, 32 rows of 32 global tile IDs (0 is empty). Written by `flagstone map`. */
  layers: z
    .record(z.string(), z.array(RowSchema).length(CHUNK_SIZE))
    .describe('Per layer, 32 rows of 32 global tile IDs (0 is empty). Written by `flagstone map`.'),
});
export type ChunkFile = z.output<typeof ChunkFileSchema>;

/** A placed entity in `entities.json`. `props` is checked against its type. */
export const PlacedEntitySchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9_-]+$/, 'Use lowercase letters, digits, _ or -.'),
  type: z.string().min(1),
  x: z.number().int().min(0),
  y: z.number().int().min(0),
  floor: z.number().int().default(0),
  props: z.record(z.string(), z.unknown()).default({}),
});
export type PlacedEntity = z.output<typeof PlacedEntitySchema>;
/** A placed entity as written, before defaults are filled in. */
export type PlacedEntityInput = z.input<typeof PlacedEntitySchema>;
/** A map's `entities.json`: the entities placed on it. */
export const EntitiesFileSchema = z.array(PlacedEntitySchema);

const TargetSchema = z.strictObject({
  x: z.number().int().min(0),
  y: z.number().int().min(0),
  floor: z.number().int().default(0),
});

/** Props schemas of the core placed-entity types. Modules add more. */
export const CORE_ENTITY_TYPES = {
  /** Where players may appear. */
  spawn_point: z.strictObject({ name: z.string().optional() }).describe('Where players may appear.'),
  /** Moves an entity that ends a step here to another map. */
  portal: z
    .strictObject({ to: TargetSchema.extend({ map: MapIdSchema }) })
    .describe('Moves an entity that ends a step here to another map.'),
  /** Moves an entity that ends a step here to another floor of this map. `x`/`y` default to the same tile. */
  stairs: z
    .strictObject({
      to: z.strictObject({
        floor: z.number().int(),
        x: z.number().int().min(0).optional(),
        y: z.number().int().min(0).optional(),
      }),
    })
    .describe('Moves an entity that ends a step here to another floor of this map. `x`/`y` default to the same tile.'),
  /** Runs a script when entered. */
  trigger: z.strictObject({ onEnter: scriptRef().optional() }).describe('Runs a script when entered.'),
} as const;
/** The placed entity types every game has. Modules add their own. */
export type CoreEntityType = keyof typeof CORE_ENTITY_TYPES;

/** `content/prefabs/<name>.prefab.json`: a reusable fragment stamped by `map stamp`. */
export const PrefabFileSchema = z.strictObject({
  ...schemaRef,
  /** Width in tiles. */
  width: z.number().int().positive().max(256).describe('Width in tiles.'),
  /** Height in tiles. */
  height: z.number().int().positive().max(256).describe('Height in tiles.'),
  /** Tilesets the prefab's tile IDs count through, like a map's. */
  tilesets: z.array(TilesetIdSchema).min(1).describe("Tilesets the prefab's tile IDs count through, like a map's."),
  /** Per layer, `height` rows of `width` global tile IDs (0 leaves the map tile unchanged). */
  layers: z
    .record(z.string(), z.array(z.array(z.number().int().min(0))))
    .describe('Per layer, `height` rows of `width` global tile IDs (0 leaves the map tile unchanged).'),
  /** Entities placed with the prefab, at positions relative to its top-left corner. */
  entities: z
    .array(PlacedEntitySchema)
    .default([])
    .describe('Entities placed with the prefab, at positions relative to its top-left corner.'),
});
export type PrefabFile = z.output<typeof PrefabFileSchema>;
