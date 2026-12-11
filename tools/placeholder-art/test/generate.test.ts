import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  decodePng,
  encodePng,
  generatePlaceholderArt,
  PLACEHOLDER_TILES,
  type RgbaImage,
  TileSizeError,
  writePlaceholderArt,
} from '../src/index.ts';

/**
 * Golden images live in test/golden. After an intended visual change, regenerate them with
 * `UPDATE_GOLDEN=1 pnpm test`, look at the new PNGs, and commit them.
 */
const goldenDir = join(dirname(fileURLToPath(import.meta.url)), 'golden');
const updateGolden = process.env.UPDATE_GOLDEN === '1';
const temps: string[] = [];

afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function differingPixels(a: RgbaImage, b: RgbaImage): number {
  let count = 0;
  for (let i = 0; i < a.data.length; i += 4) {
    if (
      a.data[i] !== b.data[i] ||
      a.data[i + 1] !== b.data[i + 1] ||
      a.data[i + 2] !== b.data[i + 2] ||
      a.data[i + 3] !== b.data[i + 3]
    ) {
      count += 1;
    }
  }
  return count;
}

function expectGolden(name: string, actual: RgbaImage): void {
  const path = join(goldenDir, name);
  if (updateGolden || !existsSync(path)) {
    if (!updateGolden) throw new Error(`Golden image ${name} is missing. Run UPDATE_GOLDEN=1 pnpm test to create it.`);
    mkdirSync(goldenDir, { recursive: true });
    writeFileSync(path, encodePng(actual));
    return;
  }
  const expected = decodePng(readFileSync(path));
  expect({ width: actual.width, height: actual.height }).toEqual({ width: expected.width, height: expected.height });
  expect(differingPixels(actual, expected), `${name}: pixels differ from the golden image`).toBe(0);
}

describe('golden images', () => {
  for (const size of [16, 32]) {
    it(`matches the ${size}px tileset and character sheet`, () => {
      const art = generatePlaceholderArt(size);
      expectGolden(`tileset-${size}.png`, art.tileset);
      expectGolden(`character-${size}.png`, art.character);
      expectGolden(`creatures-${size}.png`, art.creatures);
      expectGolden(`items-${size}.png`, art.items);
    });
  }
});

describe('generatePlaceholderArt', () => {
  it('works at any tile size in range, sizing images from the tile size', () => {
    for (const size of [4, 7, 8, 12, 24, 48, 100, 256]) {
      const art = generatePlaceholderArt(size);
      expect([art.tileset.width, art.tileset.height]).toEqual([4 * size, 3 * size]);
      expect([art.character.width, art.character.height]).toEqual([3 * size, 4 * size]);
      expect(art.spriteFile.frameWidth).toBe(size);
    }
  });

  it('is deterministic', () => {
    expect(generatePlaceholderArt(20).tileset.data).toEqual(generatePlaceholderArt(20).tileset.data);
  });

  it('draws labels only at 16px and above', () => {
    // At 8px a grass tile has only its fill and edge shading: at most three colours.
    const small = generatePlaceholderArt(8).tileset;
    const colours = new Set<string>();
    for (let y = 0; y < 8; y += 1) {
      for (let x = 0; x < 8; x += 1)
        colours.add(Array.from(small.data.slice((y * small.width + x) * 4, (y * small.width + x) * 4 + 4)).join());
    }
    expect(colours.size).toBeLessThanOrEqual(3);
  });

  it('gives every frame a transparent background', () => {
    const { character } = generatePlaceholderArt(16);
    expect(character.data[3]).toBe(0);
  });

  it('describes the tiles and the character in content files', () => {
    const { tilesetFile, spriteFile } = generatePlaceholderArt(16);
    expect(tilesetFile.count).toBe(PLACEHOLDER_TILES.length);
    const wall = PLACEHOLDER_TILES.findIndex((t) => t.name === 'wall');
    const tree = PLACEHOLDER_TILES.findIndex((t) => t.name === 'tree');
    expect(tilesetFile.tiles[String(wall)]).toEqual({ blocksMove: true, blocksSight: true });
    expect(tilesetFile.tiles[String(tree)]).toEqual({ blocksMove: true, blocksSight: true, tall: true });
    expect(tilesetFile.tiles['0']).toBeUndefined();
    expect(spriteFile.animations.walk).toEqual({ frames: [1, 2], ms: 150 });
    expect(spriteFile.animations.walk_north).toEqual({ frames: [10, 11], ms: 150 });
    expect(spriteFile.animations.idle_east).toEqual({ frames: [6], ms: 1000 });
  });

  it('rejects tile sizes out of range with a coded error', () => {
    for (const bad of [0, 3, 257, 16.5, Number.NaN]) {
      expect(() => generatePlaceholderArt(bad)).toThrow(TileSizeError);
    }
  });
});

describe('writePlaceholderArt', () => {
  it('writes the tileset and sprite files with their PNGs', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tw-art-'));
    temps.push(dir);
    const written = writePlaceholderArt(dir, 16);
    expect(decodePng(readFileSync(written.tilesetImage)).width).toBe(64);
    expect(decodePng(readFileSync(written.characterImage)).height).toBe(64);
    expect(JSON.parse(readFileSync(written.tileset, 'utf8'))).toEqual(generatePlaceholderArt(16).tilesetFile);
    expect(JSON.parse(readFileSync(written.sprite, 'utf8')).image).toBe('placeholder-character.png');
  });

  it('writes into a game folder with --game', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tw-art-'));
    temps.push(dir);
    const written = writePlaceholderArt(dir, 16, true);
    expect(written.tileset).toBe(join(dir, 'content', 'tilesets', 'placeholder.tileset.json'));
    expect(written.sprite).toBe(join(dir, 'content', 'sprites', 'character.sprite.json'));
    expect(written.extras).toContain(join(dir, 'content', 'sprites', 'rat.sprite.json'));
    expect(
      JSON.parse(readFileSync(join(dir, 'content', 'sprites', 'items.sprite.json'), 'utf8')).animations.potion,
    ).toEqual({
      frames: [3],
      ms: 1000,
    });
  });
});
