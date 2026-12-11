import { z } from 'zod';

/**
 * The parts of Tiled's JSON formats (.tmj maps, .tsj tilesets) the importer
 * reads. Objects are not strict: Tiled writes many fields the importer
 * checks one by one so it can warn about each unsupported one.
 */

/** A custom property. `class` properties carry an object value. */
export const TiledPropertySchema = z.object({
  name: z.string(),
  type: z.string().default('string'),
  propertytype: z.string().optional(),
  value: z.unknown(),
});
export type TiledProperty = z.output<typeof TiledPropertySchema>;

const properties = z.array(TiledPropertySchema).default([]);

export const TiledTileSchema = z.object({
  id: z.number().int().min(0),
  type: z.string().optional(),
  class: z.string().optional(),
  properties,
  animation: z.array(z.object({ tileid: z.number().int().min(0), duration: z.number().int().positive() })).optional(),
  image: z.string().optional(),
  objectgroup: z.unknown().optional(),
});

/** A tileset as in a .tsj file or embedded in a map (embedded ones also have `firstgid`). */
export const TiledTilesetSchema = z.object({
  name: z.string(),
  image: z.string().optional(),
  imagewidth: z.number().int().optional(),
  imageheight: z.number().int().optional(),
  columns: z.number().int().min(0),
  tilecount: z.number().int().min(0),
  tilewidth: z.number().int().positive(),
  tileheight: z.number().int().positive(),
  margin: z.number().int().min(0).default(0),
  spacing: z.number().int().min(0).default(0),
  tiles: z.array(TiledTileSchema).default([]),
  properties,
  wangsets: z.array(z.unknown()).optional(),
  tileoffset: z.object({ x: z.number(), y: z.number() }).optional(),
});
export type TiledTileset = z.output<typeof TiledTilesetSchema>;

export const TiledTilesetRefSchema = z.union([
  z.object({ firstgid: z.number().int().positive(), source: z.string() }),
  TiledTilesetSchema.extend({ firstgid: z.number().int().positive() }),
]);

export const TiledObjectSchema = z.object({
  id: z.number().int(),
  name: z.string().default(''),
  type: z.string().optional(),
  class: z.string().optional(),
  x: z.number(),
  y: z.number(),
  width: z.number().default(0),
  height: z.number().default(0),
  rotation: z.number().default(0),
  gid: z.number().int().optional(),
  point: z.boolean().optional(),
  ellipse: z.boolean().optional(),
  polygon: z.array(z.unknown()).optional(),
  polyline: z.array(z.unknown()).optional(),
  text: z.unknown().optional(),
  template: z.string().optional(),
  properties,
});
export type TiledObject = z.output<typeof TiledObjectSchema>;

const layerCommon = {
  id: z.number().int().optional(),
  name: z.string(),
  visible: z.boolean().default(true),
  opacity: z.number().default(1),
  offsetx: z.number().default(0),
  offsety: z.number().default(0),
  parallaxx: z.number().default(1),
  parallaxy: z.number().default(1),
  tintcolor: z.string().optional(),
  properties,
};

export const TiledTileLayerSchema = z.object({
  ...layerCommon,
  type: z.literal('tilelayer'),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  data: z.union([z.array(z.number().int().min(0)), z.string()]).optional(),
  chunks: z.array(z.unknown()).optional(),
  encoding: z.enum(['csv', 'base64']).default('csv'),
  compression: z.enum(['', 'zlib', 'gzip', 'zstd']).default(''),
});
export type TiledTileLayer = z.output<typeof TiledTileLayerSchema>;

export const TiledObjectLayerSchema = z.object({
  ...layerCommon,
  type: z.literal('objectgroup'),
  objects: z.array(TiledObjectSchema).default([]),
});
export type TiledObjectLayer = z.output<typeof TiledObjectLayerSchema>;

export const TiledImageLayerSchema = z.object({ ...layerCommon, type: z.literal('imagelayer') });

export type TiledGroupLayer = {
  type: 'group';
  name: string;
  visible: boolean;
  opacity: number;
  offsetx: number;
  offsety: number;
  properties: TiledProperty[];
  layers: TiledLayer[];
};
export type TiledLayer = TiledTileLayer | TiledObjectLayer | z.output<typeof TiledImageLayerSchema> | TiledGroupLayer;

export const TiledLayerSchema: z.ZodType<TiledLayer> = z.lazy(() =>
  z.discriminatedUnion('type', [
    TiledTileLayerSchema,
    TiledObjectLayerSchema,
    TiledImageLayerSchema,
    z.object({
      ...layerCommon,
      type: z.literal('group'),
      layers: z.array(TiledLayerSchema).default([]),
    }),
  ]),
) as z.ZodType<TiledLayer>;

export const TiledMapSchema = z.object({
  type: z.literal('map').default('map'),
  orientation: z.string(),
  renderorder: z.string().optional(),
  infinite: z.boolean().default(false),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  tilewidth: z.number().int().positive(),
  tileheight: z.number().int().positive(),
  layers: z.array(TiledLayerSchema),
  tilesets: z.array(TiledTilesetRefSchema),
  properties,
});
export type TiledMap = z.output<typeof TiledMapSchema>;
