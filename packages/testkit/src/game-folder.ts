import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import type { GameFolderSpec } from './ascii-game.ts';

export type { GameFolderSpec };

/** Rows of a 32x32 chunk layer filled with one tile, with overrides. */
export function rows(fill: number, overrides: Record<string, number> = {}): number[][] {
  return Array.from({ length: 32 }, (_, y) => Array.from({ length: 32 }, (_, x) => overrides[`${x},${y}`] ?? fill));
}

/** Rows of a 32x32 chunk layer with `fill` inside the top-left `width` x `height` area and 0 elsewhere. */
export function area(width: number, height: number, fill: number): number[][] {
  return Array.from({ length: 32 }, (_, y) =>
    Array.from({ length: 32 }, (_, x) => (x < width && y < height ? fill : 0)),
  );
}

/** A small valid project: 40x40 town with floors 0 and 1, a cave, stairs and a portal. Tile 1 grass, 2 wall. */
export function demoGameSpec(): GameFolderSpec {
  return {
    config: {
      id: 'demo',
      name: 'Demo',
      tileSize: 16,
      startMap: 'demo:town',
      startPosition: { x: 2, y: 2 },
      player: { sprite: 'demo:hero' },
    },
    files: {
      'content/tilesets/terrain.tileset.json': {
        image: 'terrain.png',
        columns: 2,
        count: 4,
        tiles: { '1': { blocksMove: true, blocksSight: true } },
      },
      'content/sprites/hero.sprite.json': {
        image: 'hero.png',
        frameWidth: 16,
        frameHeight: 16,
        animations: { idle: { frames: [0], ms: 500 }, walk: { frames: [1, 2], ms: 150 } },
      },
      'content/maps/town/map.json': {
        width: 40,
        height: 40,
        floors: [0, 1],
        tilesets: ['demo:terrain'],
        layers: [
          { id: 'ground', pass: 'ground' },
          { id: 'roof', pass: 'overhead' },
        ],
      },
      'content/maps/town/chunks/0/0_0.json': { layers: { ground: rows(1, { '5,5': 2 }) } },
      // The upper floor: a 6x6 room at the top-left corner.
      'content/maps/town/chunks/1/0_0.json': { layers: { ground: area(6, 6, 1) } },
      'content/maps/cave/chunks/0/0_0.json': { layers: { ground: area(10, 10, 1) } },
      'content/maps/town/entities.json': [
        { id: 'up', type: 'stairs', x: 3, y: 3, props: { to: { floor: 1 } } },
        { id: 'to_cave', type: 'portal', x: 4, y: 4, props: { to: { map: 'demo:cave', x: 1, y: 1 } } },
        { id: 'start', type: 'spawn_point', x: 2, y: 2 },
      ],
      'content/maps/cave/map.json': {
        width: 10,
        height: 10,
        tilesets: ['demo:terrain'],
        layers: [{ id: 'ground', pass: 'ground' }],
      },
      'content/prefabs/hut.prefab.json': {
        width: 3,
        height: 2,
        tilesets: ['demo:terrain'],
        layers: {
          ground: [
            [2, 2, 2],
            [2, 1, 2],
          ],
        },
        entities: [],
      },
    },
    images: {
      'content/tilesets/terrain.png': { width: 32, height: 32 },
      'content/sprites/hero.png': { width: 48, height: 16 },
    },
  };
}

/** A PNG header with the given size; enough for the loader, which reads only the size. */
export function fakePng(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(33);
  bytes.set([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  bytes.set([8, 6, 0, 0, 0], 24);
  return bytes;
}

const PALETTE = [
  [86, 160, 72],
  [110, 110, 120],
  [200, 170, 110],
  [60, 110, 200],
  [190, 70, 60],
  [230, 210, 90],
  [140, 90, 170],
  [70, 180, 180],
] as const;

/**
 * A real RGBA PNG where each `cell` x `cell` square has its own colour
 * (cycling through a palette, with a darker 1 px edge), so renders of
 * placeholder tilesets show which tile is where.
 */
export function patternPng(width: number, height: number, cell: number): Uint8Array {
  const columns = Math.max(1, Math.ceil(width / cell));
  const raw = new Uint8Array(height * (width * 4 + 1));
  for (let y = 0; y < height; y++) {
    const row = y * (width * 4 + 1);
    for (let x = 0; x < width; x++) {
      const index = Math.floor(y / cell) * columns + Math.floor(x / cell);
      const [r, g, b] = PALETTE[index % PALETTE.length] ?? [0, 0, 0];
      const edge = x % cell === 0 || y % cell === 0 ? 0.7 : 1;
      raw.set([Math.round(r * edge), Math.round(g * edge), Math.round(b * edge), 255], row + 1 + x * 4);
    }
  }
  const chunk = (type: string, data: Uint8Array): Uint8Array => {
    const out = new Uint8Array(12 + data.length);
    const view = new DataView(out.buffer);
    view.setUint32(0, data.length);
    out.set(new TextEncoder().encode(type), 4);
    out.set(data, 8);
    view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
    return out;
  };
  const ihdr = new Uint8Array(13);
  const hv = new DataView(ihdr.buffer);
  hv.setUint32(0, width);
  hv.setUint32(4, height);
  ihdr.set([8, 6, 0, 0, 0], 8);
  const parts = [
    new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', new Uint8Array(0)),
  ];
  const png = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    png.set(p, at);
    at += p.length;
  }
  return png;
}

/** Chunk JSON with one row per line, as the engine writes it. */
function chunkJson(value: unknown): string {
  const layers =
    typeof value === 'object' && value !== null && 'layers' in value && typeof value.layers === 'object'
      ? Object.entries(value.layers ?? {})
      : [];
  const body = layers
    .map(([id, rows]) => {
      const lines = Array.isArray(rows) ? rows.map((r) => `      ${JSON.stringify(r)}`) : [];
      return `    ${JSON.stringify(id)}: [\n${lines.join(',\n')}\n    ]`;
    })
    .join(',\n');
  return `{\n  "layers": {\n${body}\n  }\n}\n`;
}

/**
 * Writes a spec to disk as a game folder (a new temp folder unless `dir`
 * is given) and returns its path. The config becomes a plain
 * `export default {...}` so it needs no imports.
 */
export function writeGameFolder(spec: GameFolderSpec, dir?: string): string {
  const root = dir ?? mkdtempSync(join(tmpdir(), 'tw-game-'));
  const put = (path: string, data: string | Uint8Array): void => {
    const full = join(root, ...path.split('/'));
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, data);
  };
  put('flagstone.config.ts', `export default ${JSON.stringify(spec.config, null, 2)};\n`);
  for (const [path, value] of Object.entries(spec.files))
    put(
      path,
      typeof value === 'string'
        ? value
        : /\/chunks\//.test(path)
          ? chunkJson(value)
          : `${JSON.stringify(value, null, 2)}\n`,
    );
  const cell = typeof spec.config.tileSize === 'number' ? spec.config.tileSize : 16;
  for (const [path, size] of Object.entries(spec.images))
    if (size !== null) put(path, patternPng(size.width, size.height, cell));
  for (const path of spec.assets ?? []) put(path, SILENT_WAV);
  return root;
}

/** A valid WAV with one silent sample (8 kHz, 8-bit mono). */
const SILENT_WAV = Buffer.from('UklGRiUAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQEAAACA', 'base64');
