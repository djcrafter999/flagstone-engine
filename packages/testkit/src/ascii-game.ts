import {
  CHUNK_SIZE,
  formatProblem,
  type ImageInfo,
  loadProject,
  type PlacedEntityInput,
  type Project,
  type ProjectSource,
  validateProject,
} from '@flagstone-engine/schema';
import { moduleValidateOptions, resolveModules } from '@flagstone-engine/sim';

/**
 * A game folder described in memory: config object, content files (JSON
 * values or text) and image sizes. No Node APIs, so `sim` tests can use it.
 */
export interface GameFolderSpec {
  config: Record<string, unknown>;
  files: Record<string, unknown>;
  images: Record<string, ImageInfo>;
  /** Sound files by path (written as tiny silent WAVs). */
  assets?: readonly string[];
}

/** The spec as a `ProjectSource` for `loadProject`. */
export function specSource(spec: GameFolderSpec): ProjectSource {
  return {
    configFile: 'flagstone.config.ts',
    config: spec.config,
    files: new Map(
      Object.entries(spec.files).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v, null, 2)]),
    ),
    images: new Map(Object.entries(spec.images)),
    assets: new Set(spec.assets ?? []),
  };
}

/** Loads and validates a spec; throws with every problem listed if it has errors. */
export function projectOf(spec: GameFolderSpec, scripts?: ReadonlySet<string>): Project {
  const modules = resolveModules(
    Array.isArray(spec.config.modules) ? spec.config.modules : [],
    'flagstone:server-module',
    'flagstone.config.ts',
  );
  const loaded = loadProject(specSource(spec), { contentTypes: modules.contentTypes });
  const problems = [
    ...loaded.problems,
    ...modules.problems,
    ...(loaded.project === null
      ? []
      : validateProject(loaded.project, {
          ...moduleValidateOptions(modules),
          ...(scripts === undefined ? {} : { scripts }),
        })),
  ].filter((p) => p.severity === 'error');
  if (loaded.project === null || problems.length > 0)
    throw new Error(`The game definition is invalid:\n${problems.map(formatProblem).join('\n')}`);
  return loaded.project;
}

/** One map drawn as text: floor 0 rows, optional other floors, placed entities. */
export interface AsciiMapSpec {
  readonly rows: readonly string[];
  /** Other floors' rows, by floor number. Same size as `rows`. */
  readonly floors?: Readonly<Record<number, readonly string[]>>;
  readonly entities?: readonly PlacedEntityInput[];
  /** What the map's instances save (03-content-and-maps.md). */
  readonly persistence?: { readonly entities?: boolean; readonly tiles?: boolean };
  /** Which instance a player entering the map gets (`shared`, or a module's policy). */
  readonly instancePolicy?: string;
  /** The map's `properties` (module settings such as `lighting`, `weather`, `music`). */
  readonly properties?: Readonly<Record<string, unknown>>;
}

/** What a test game has besides its first map. */
export interface AsciiGameOptions extends Omit<AsciiMapSpec, 'rows'> {
  /** Config fields to override (e.g. `allowDiagonal`, `startPosition`, `player`). */
  readonly config?: Record<string, unknown>;
  /** More files by path, e.g. module content (`content/items/potion.json`). */
  readonly files?: Readonly<Record<string, unknown>>;
  /** More maps, by name (`cave` -> `test:cave`). */
  readonly maps?: Readonly<Record<string, AsciiMapSpec>>;
}

/** Tile IDs of the test tileset by character. Anything not listed is floor. */
const TILE_OF: Readonly<Record<string, number>> = { ' ': 0, '.': 1, '#': 2, '~': 3, '=': 4 };

function mapFiles(name: string, map: AsciiMapSpec): Record<string, unknown> {
  const width = Math.max(0, ...map.rows.map((r) => r.length));
  const height = map.rows.length;
  const floorRows = new Map<number, readonly string[]>([
    [0, map.rows],
    ...Object.entries(map.floors ?? {}).map(([f, rows]) => [Number(f), rows] as const),
  ]);
  const floors = [...floorRows.keys()].sort((a, b) => a - b);
  const files: Record<string, unknown> = {
    [`content/maps/${name}/map.json`]: {
      width,
      height,
      floors,
      tilesets: ['test:tiles'],
      layers: [{ id: 'ground', pass: 'ground' }],
      ...(map.persistence === undefined ? {} : { persistence: map.persistence }),
      ...(map.instancePolicy === undefined ? {} : { instancePolicy: map.instancePolicy }),
      ...(map.properties === undefined ? {} : { properties: map.properties }),
    },
  };
  for (const [floor, rows] of floorRows)
    for (let cy = 0; cy * CHUNK_SIZE < height; cy++)
      for (let cx = 0; cx * CHUNK_SIZE < width; cx++) {
        let any = false;
        const grid = Array.from({ length: CHUNK_SIZE }, (_, y) =>
          Array.from({ length: CHUNK_SIZE }, (_, x) => {
            const ch = rows[cy * CHUNK_SIZE + y]?.[cx * CHUNK_SIZE + x];
            const tile = ch === undefined ? 0 : (TILE_OF[ch] ?? 1);
            if (tile !== 0) any = true;
            return tile;
          }),
        );
        if (any) files[`content/maps/${name}/chunks/${floor}/${cx}_${cy}.json`] = { layers: { ground: grid } };
      }
  if ((map.entities ?? []).length > 0) files[`content/maps/${name}/entities.json`] = map.entities;
  return files;
}

/**
 * A small game from ASCII rows, for tests. Map `test:map` (plus `maps`):
 * `#` wall (blocks movement and sight), `.` floor, `~` mud (`moveCost` 2),
 * `=` window (blocks movement, not sight), space = empty (no tile; nobody
 * stands there). Any other character is floor, so rows can carry labels.
 * The start position is the first walkable tile unless `config` sets one.
 */
export function asciiGame(rows: readonly string[], options: AsciiGameOptions = {}): GameFolderSpec {
  // Start on the first walkable tile, reading rows top to bottom.
  let start = { x: 0, y: 0 };
  for (let y = rows.length - 1; y >= 0; y--)
    for (let x = (rows[y]?.length ?? 0) - 1; x >= 0; x--) {
      const ch = rows[y]?.[x] ?? ' ';
      if (ch !== ' ' && ch !== '#' && ch !== '=') start = { x, y };
    }
  return {
    config: {
      id: 'test',
      name: 'Test',
      tileSize: 16,
      startMap: 'test:map',
      startPosition: start,
      player: { sprite: 'test:hero' },
      ...options.config,
    },
    files: {
      'content/tilesets/tiles.tileset.json': {
        image: 'tiles.png',
        columns: 2,
        count: 4,
        tiles: {
          '1': { blocksMove: true, blocksSight: true },
          '2': { moveCost: 2 },
          '3': { blocksMove: true },
        },
      },
      'content/sprites/hero.sprite.json': {
        image: 'hero.png',
        frameWidth: 16,
        frameHeight: 16,
        animations: { idle: { frames: [0], ms: 100 }, walk: { frames: [1, 2], ms: 100 } },
      },
      ...mapFiles('map', { rows, ...options }),
      ...Object.assign({}, ...Object.entries(options.maps ?? {}).map(([name, m]) => mapFiles(name, m))),
      ...options.files,
    },
    images: {
      'content/tilesets/tiles.png': { width: 32, height: 32 },
      'content/sprites/hero.png': { width: 48, height: 16 },
    },
  };
}
