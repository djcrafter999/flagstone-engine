import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  emptyProject,
  fileText,
  GameConfigSchema,
  getTile,
  loadProject,
  mapFiles,
  type Project,
} from '@flagstone-engine/schema';
import { describe, expect, it } from 'vitest';
import { exportTiled, importTiled, type TiledImportResult } from '../src/index.ts';

const FIXTURE = join(import.meta.dirname, 'fixtures', 'village');
const read = (rel: string): unknown => JSON.parse(readFileSync(join(FIXTURE, rel), 'utf8'));
const config = GameConfigSchema.parse({
  id: 'demo',
  name: 'Demo',
  tileSize: 16,
  startMap: 'demo:village',
  startPosition: { x: 1, y: 1 },
  player: { sprite: 'demo:hero' },
});

function importFixture(): TiledImportResult {
  return importTiled({
    map: read('village.tmj'),
    mapFile: 'village.tmj',
    readTileset: (source) => read(source),
    gameId: 'demo',
    mapName: 'village',
    tileSize: 16,
  });
}

/** A project holding only the import's result, and the text of every file it consists of. */
function projectOf(result: TiledImportResult): { project: Project; files: Map<string, string> } {
  const project = emptyProject(config);
  for (const t of result.tilesets) {
    project.tilesets.set(t.id, t);
    project.images.set(t.imagePath, { width: t.columns * 16, height: Math.ceil(t.count / t.columns) * 16 });
  }
  if (result.map !== null) project.maps.set(result.map.id, result.map);
  const paths = [...result.tilesets.map((t) => t.file), ...(result.map === null ? [] : mapFiles(result.map))];
  const files = new Map<string, string>();
  for (const p of paths) {
    const text = fileText(project, p);
    if (text !== null) files.set(p, text);
  }
  return { project, files };
}

describe('importTiled', () => {
  const result = importFixture();
  const map = result.map;
  if (map === null) throw new Error(JSON.stringify(result.problems, null, 2));

  it('converts layers by name, floors, tilesets with properties and global IDs', () => {
    expect(map.id).toBe('demo:village');
    expect(map.meta).toMatchObject({
      width: 40,
      height: 36,
      floors: [0, 1],
      tilesets: ['demo:terrain', 'demo:props'],
      layers: [
        { id: 'ground', pass: 'ground' },
        { id: 'trees', pass: 'sorted' },
      ],
      properties: { music: 'calm' },
    });
    const [terrain, props] = result.tilesets;
    expect(terrain).toMatchObject({
      file: 'content/tilesets/terrain.tileset.json',
      columns: 4,
      count: 8,
      image: 'terrain.png',
    });
    expect(terrain?.tiles['2']).toMatchObject({ blocksMove: true, blocksSight: true });
    expect(terrain?.tiles['3']?.moveCost).toBe(2);
    expect(terrain?.tiles['5']?.animation).toEqual([
      { tile: 5, ms: 300 },
      { tile: 6, ms: 200 },
    ]);
    expect(terrain?.tiles['6']?.tags).toEqual(['water', 'deep']);
    expect(terrain?.tiles['7']?.tall).toBe(true);
    expect(props?.tiles['0']?.tall).toBe(true);
    expect(result.images).toEqual([
      { from: 'terrain.png', to: 'content/tilesets/terrain.png' },
      { from: 'props.png', to: 'content/tilesets/props.png' },
    ]);
    // Terrain keeps IDs 1-8; Props (Tiled firstgid 20) follows directly at 9.
    expect(getTile(map, 0, 'ground', 0, 0)).toBe(3);
    expect(getTile(map, 0, 'ground', 1, 1)).toBe(1);
    expect(getTile(map, 0, 'ground', 7, 7)).toBe(2);
    expect(getTile(map, 0, 'trees', 33, 12)).toBe(9);
    expect(getTile(map, 0, 'trees', 30, 30)).toBe(10);
    expect(getTile(map, 1, 'ground', 2, 2)).toBe(1);
    expect(getTile(map, 1, 'ground', 7, 2)).toBe(0);
  });

  it('turns objects into placed entities by class', () => {
    expect(map.entities).toEqual([
      { id: 'to_town', type: 'portal', x: 3, y: 2, floor: 0, props: { to: { map: 'demo:village', x: 20, y: 20 } } },
      { id: 'up', type: 'stairs', x: 4, y: 3, floor: 0, props: { to: { floor: 1 } } },
      { id: 'spawn_here', type: 'spawn_point', x: 10, y: 10, floor: 0, props: {} },
    ]);
  });

  it('warns about everything it drops or changes', () => {
    const warnings = result.problems.map((p) => `${p.code} ${p.path}`);
    expect(result.problems.every((p) => p.severity === 'warning')).toBe(true);
    expect(warnings).toEqual([
      'TW1065 /tilesets/1/tiles/0/properties',
      'TW1064 /layers/0/layers/0/data',
      'TW1067 /layers/0/layers/1/name',
      'TW1066 /layers/2/objects/2',
      'TW1066 /layers/2/objects/3',
      'TW1066 /layers/2/objects/3/name',
      'TW1063 /layers/3',
    ]);
    expect(result.problems.every((p) => p.file === 'village.tmj' && p.fix.length > 0)).toBe(true);
  });

  it('gives a project that loads without problems', () => {
    const { project, files } = projectOf(result);
    const loaded = loadProject({
      configFile: 'flagstone.config.ts',
      config,
      files,
      images: project.images,
    });
    expect(loaded.problems.filter((p) => p.severity === 'error')).toEqual([]);
    expect(loaded.project?.maps.get('demo:village')?.entities).toHaveLength(3);
  });

  it('round-trips: export to Tiled and import again gives the same files', () => {
    const first = projectOf(result);
    const village = first.project.maps.get('demo:village');
    if (village === undefined) throw new Error('no map');
    const exported = exportTiled(first.project, village);
    expect(exported.images).toEqual([
      { from: 'content/tilesets/terrain.png', to: 'terrain.png' },
      { from: 'content/tilesets/props.png', to: 'props.png' },
    ]);
    const again = importTiled({
      map: JSON.parse(JSON.stringify(exported.map)),
      mapFile: 'village.tmj',
      readTileset: (source) => exported.tilesets[source],
      gameId: 'demo',
      mapName: 'village',
      tileSize: 16,
    });
    expect(again.problems).toEqual([]);
    expect(projectOf(again).files).toEqual(first.files);
  });

  it('reports errors with locations and fixes', () => {
    const bad = (map: unknown, readTileset: (s: string) => unknown = () => undefined) =>
      importTiled({ map, mapFile: 'm.tmj', readTileset, gameId: 'demo', mapName: 'm', tileSize: 16 });
    expect(bad({ hello: 1 }).problems[0]).toMatchObject({ code: 'TW1060', severity: 'error', file: 'm.tmj' });
    const base = { orientation: 'orthogonal', width: 2, height: 2, tilewidth: 16, tileheight: 16, layers: [] };
    expect(bad({ ...base, orientation: 'isometric', tilesets: [] }).problems[0]).toMatchObject({
      code: 'TW1061',
      path: '/orientation',
    });
    expect(bad({ ...base, tilewidth: 32, tileheight: 32, tilesets: [] }).problems[0]).toMatchObject({
      code: 'TW1061',
      path: '/tilewidth',
    });
    expect(bad({ ...base, tilesets: [{ firstgid: 1, source: 'gone.tsj' }] }).problems[0]).toMatchObject({
      code: 'TW1062',
      path: '/tilesets/0/source',
    });
    const zstd = bad({
      ...base,
      tilesets: [],
      layers: [
        { type: 'tilelayer', name: 'g', width: 2, height: 2, data: 'AAAA', encoding: 'base64', compression: 'zstd' },
      ],
    });
    expect(zstd.problems[0]).toMatchObject({ code: 'TW1068', path: '/layers/0/compression' });
    const stray = bad({
      ...base,
      tilesets: [],
      layers: [{ type: 'tilelayer', name: 'g', width: 2, height: 2, data: [0, 5, 0, 0] }],
    });
    expect(stray.problems[0]).toMatchObject({ code: 'TW1068', path: '/layers/0/data' });
    expect(stray.map).toBeNull();
  });
});
