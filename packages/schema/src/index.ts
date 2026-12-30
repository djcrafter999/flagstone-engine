/**
 * Content and map schemas (zod), IDs, project loading, validation, edit
 * operations and JSON Schema export. Runs in Node and browsers: no file
 * system access; loaders pass file contents in.
 */

export {
  type ContentCheck,
  type ContentFinding,
  type EntityTypeRegistry,
  type ValidateOptions,
  validateProject,
} from './check.ts';
export { type CodeInfo, codeInfo, PROBLEM_AREAS, PROBLEM_CODES, type ProblemArea } from './codes.ts';
export { defineGame, type GameConfig, type GameConfigInput, GameConfigSchema } from './config.ts';
export {
  AnimationSchema,
  CHUNK_SIZE,
  type ChunkFile,
  ChunkFileSchema,
  CORE_ENTITY_TYPES,
  type CoreEntityType,
  EntitiesFileSchema,
  type LayerPass,
  LayerPassSchema,
  type MapFile,
  type MapFileInput,
  MapFileSchema,
  type PlacedEntity,
  type PlacedEntityInput,
  PlacedEntitySchema,
  type PrefabFile,
  PrefabFileSchema,
  type SpriteFile,
  SpriteFileSchema,
  type TileProperties,
  TilePropertiesSchema,
  type TilesetFile,
  TilesetFileSchema,
} from './content.ts';
export {
  type Brand,
  CONTENT_ID_PATTERN,
  type EntityId,
  EntityIdSchema,
  GAME_ID_PATTERN,
  type GameId,
  GameIdSchema,
  type MapId,
  MapIdSchema,
  type SpriteId,
  SpriteIdSchema,
  type TilesetId,
  TilesetIdSchema,
} from './ids.ts';
export { lineOfOffset, lineOfPointer } from './json-locate.ts';
export {
  type GameSchemaInput,
  gameJsonSchemas,
  type JsonSchemaFile,
  jsonSchemas,
  REF_KEYWORD,
  toJsonSchema,
} from './json-schema.ts';
export { type LoadProjectOptions, type LoadProjectResult, loadProject } from './load.ts';
export {
  type AsciiMap,
  type AsciiOptions,
  analyzeMap,
  type Cell,
  mapAscii,
  mapEntryPoints,
  reachableCells,
} from './map-analysis.ts';
export {
  DEFAULT_LAYERS,
  MapBuildError,
  MapBuilder,
  MapEditor,
  type NewMapOptions,
  type TileRef,
  type Where,
} from './map-builder.ts';
export {
  type ApplyOptions,
  type ApplyResult,
  applyOps,
  type EditOp,
  EditOpSchema,
  type MapSnapshot,
  MapSnapshotSchema,
} from './ops.ts';
export { dirOf, joinPath, relativePath } from './paths.ts';
export { closest, editDistance, formatProblem, type Problem, unknownRefFix } from './problems.ts';
export {
  ASSET_EXTENSIONS,
  type ChunkData,
  type ChunkLayer,
  type ContentEntry,
  type ContentKind,
  cellBlocksMove,
  chunkFilePath,
  chunkKey,
  emptyProject,
  firstGids,
  getTile,
  gidLimit,
  type ImageInfo,
  isBroken,
  knownIds,
  type MapDef,
  type PrefabDef,
  type Project,
  type ProjectSource,
  parseChunkKey,
  resolveGid,
  type SpriteDef,
  setTile,
  type TilesetDef,
  tileProperties,
} from './project.ts';
export { FILE_REF, type FoundRef, fileRef, findRefs, ref, refType, scriptRef } from './refs.ts';
export { chunkText, fileText, mapFiles, toJson } from './serialize.ts';
export { type PickRef, skeleton } from './skeleton.ts';

/** The npm name of this package. */
export const packageName = '@flagstone-engine/schema';

/** zod, the engine's version, for games and modules that define schemas. */
export { z } from 'zod';
