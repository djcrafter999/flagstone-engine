import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { contactSheet, gridFor, guessGrids, type Image, readPng } from '../src/art.ts';
import { compact, defaultAnims, directionRows, indexList, parseAnims } from '../src/art-command.ts';
import { runCli } from '../src/index.ts';

const here = dirname(fileURLToPath(import.meta.url));
const template = join(here, '../../../examples/template');
const tileset = join(template, 'content/tilesets/placeholder-tileset.png');
const character = join(template, 'content/sprites/placeholder-character.png');
const creatures = join(template, 'content/sprites/placeholder-creatures.png');
// Own folder: test files run in parallel and afterAll removes only this one (#63).
const tmp = join(here, '.tmp', 'art');
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

async function game(): Promise<string> {
  mkdirSync(tmp, { recursive: true });
  const dir = join(mkdtempSync(join(tmp, 'art-')), 'g');
  const r = await run(['new', dir, '--json']);
  if (r.code !== 0) throw new Error(r.out + r.err);
  return dir;
}

async function run(args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const result = await runCli(args, { out: (t) => out.push(t), err: (t) => err.push(t) });
  return { code: result.code, out: out.join(''), err: err.join('') };
}

const blank = (width: number, height: number): Image => ({ width, height, data: new Uint8Array(width * height * 4) });

describe('art helpers', () => {
  it('fits grids with margin and spacing', () => {
    expect(gridFor(blank(64, 32), 32, 32)).toMatchObject({ columns: 2, rows: 1 });
    expect(gridFor(blank(67, 34), 32, 32, 1, 1)).toMatchObject({ columns: 2, rows: 1, margin: 1, spacing: 1 });
    expect(gridFor(blank(65, 32), 32, 32)).toBeNull();
  });

  it('guesses the grid of the placeholder sheets', () => {
    expect(guessGrids(readPng(readFileSync(tileset)))[0]?.grid).toMatchObject({ tileWidth: 32, columns: 4, rows: 3 });
    expect(guessGrids(readPng(readFileSync(character)))[0]?.grid).toMatchObject({ tileWidth: 32, columns: 3, rows: 4 });
    // The preferred size wins when it fits.
    expect(guessGrids(readPng(readFileSync(tileset)), 16)[0]?.grid.tileWidth).toBe(16);
  });

  it('draws a larger contact sheet', () => {
    const img = readPng(readFileSync(tileset));
    const grid = gridFor(img, 32, 32);
    if (grid === null) throw new Error('no grid');
    const sheet = contactSheet(img, grid);
    expect(sheet.width).toBe(img.width * 2);
    expect(sheet.data.length).toBe(sheet.width * sheet.height * 4);
    // A region: 2 x 1 cells, drawn larger.
    const part = contactSheet(img, grid, { col: 1, row: 1, columns: 2, rows: 1 });
    expect([part.width, part.height]).toEqual([64 * 16, 32 * 16]);
  });

  it('parses lists and animation specs', () => {
    expect(indexList('--blocking', '0,2,4-6')).toEqual([0, 2, 4, 5, 6]);
    expect(() => indexList('--blocking', '3-1')).toThrow(/backwards/);
    expect(compact([1, 2, 3, 7, 9, 10])).toBe('1-3,7,9-10');
    expect(parseAnims('idle=0;walk=1-3@120', 6)).toEqual({
      idle: { frames: [0], ms: 1000 },
      walk: { frames: [1, 2, 3], ms: 120 },
    });
    expect(() => parseAnims('idle=9', 6)).toThrow(/frames 0-5/);
    expect(defaultAnims(3, 4)['walk_east']).toEqual({ frames: [6, 7, 8], ms: 150 });
    expect(directionRows('south+east,west,north,-')).toEqual([['south', 'east'], ['west'], ['north'], []]);
    expect(() => directionRows('up')).toThrow(/not south/);
    expect(defaultAnims(4, 1)).toEqual({ idle: { frames: [0], ms: 1000 }, walk: { frames: [0, 1, 2, 3], ms: 150 } });
  });
});

describe('flagstone art', () => {
  it('inspect reports the grid and writes a contact sheet', async () => {
    const out = join(tmp, 'sheet.png');
    const r = await run(['art', 'inspect', tileset, '--dir', template, '--out', out, '--json']);
    expect(r.code).toBe(0);
    const result = JSON.parse(r.out) as { grid: { columns: number }; cells: number; contactSheet: string };
    expect(result.grid.columns).toBe(4);
    expect(result.cells).toBe(12);
    expect(existsSync(out)).toBe(true);
  });

  it('inspect fails with TWA003 and TWA004', async () => {
    expect((await run(['art', 'inspect', join(tmp, 'none.png'), '--json'])).out).toContain('TWA003');
    const r = await run(['art', 'inspect', tileset, '--tile-size', '7', '--json']);
    expect(r.code).toBe(1);
    expect(r.out).toContain('TWA004');
  });

  it('tileset --animate writes tile animations', async () => {
    const dir = await game();
    const r = await run([
      'art',
      'tileset',
      tileset,
      '--name',
      'water',
      '--animate',
      '1,2@600; 8-10',
      '--dir',
      dir,
      '--json',
    ]);
    expect(r.out).toContain('"ok":true');
    const file = JSON.parse(readFileSync(join(dir, 'content/tilesets/water.tileset.json'), 'utf8')) as {
      tiles: Record<string, unknown>;
    };
    expect(file.tiles).toEqual({
      '1': {
        animation: [
          { tile: 1, ms: 600 },
          { tile: 2, ms: 600 },
        ],
      },
      '8': {
        animation: [
          { tile: 8, ms: 300 },
          { tile: 9, ms: 300 },
          { tile: 10, ms: 300 },
        ],
      },
    });
    expect((await run(['validate', dir, '--json'])).code).toBe(0);
    const bad = await run(['art', 'tileset', tileset, '--name', 'w2', '--animate', '3@100', '--dir', dir, '--json']);
    expect(bad.out).toContain('TWA005');
  });

  it('tileset adds a tileset the game loads', async () => {
    const dir = await game();
    const r = await run([
      'art',
      'tileset',
      tileset,
      '--name',
      'terrain',
      '--blocking',
      '4-5',
      '--opaque',
      '6',
      '--dir',
      dir,
      '--json',
    ]);
    expect(r.out).toContain('"ok":true');
    const file = JSON.parse(readFileSync(join(dir, 'content/tilesets/terrain.tileset.json'), 'utf8')) as unknown;
    expect(file).toEqual({
      image: 'terrain.png',
      columns: 4,
      count: 12,
      tiles: { '4': { blocksMove: true }, '5': { blocksMove: true }, '6': { blocksMove: true, blocksSight: true } },
    });
    expect(existsSync(join(dir, 'content/tilesets/terrain.png'))).toBe(true);
    expect((await run(['validate', dir, '--json'])).code).toBe(0);
    // Again without --force: refused.
    expect((await run(['art', 'tileset', tileset, '--name', 'terrain', '--dir', dir, '--json'])).out).toContain(
      'TWC035',
    );
    // --force keeps hand-added properties and adds the new ones.
    const path = join(dir, 'content/tilesets/terrain.tileset.json');
    writeFileSync(path, readFileSync(path, 'utf8').replace('"blocksSight": true', '"blocksSight": true, "tall": true'));
    expect(
      (
        await run([
          'art',
          'tileset',
          tileset,
          '--name',
          'terrain',
          '--blocking',
          '7',
          '--force',
          '--dir',
          dir,
          '--json',
        ])
      ).code,
    ).toBe(0);
    const again = JSON.parse(readFileSync(path, 'utf8')) as { tiles: Record<string, unknown> };
    expect(again.tiles['6']).toEqual({ blocksMove: true, blocksSight: true, tall: true });
    expect(again.tiles['7']).toEqual({ blocksMove: true });
    // A tile outside the image.
    expect(
      (await run(['art', 'tileset', tileset, '--name', 'x', '--blocking', '40', '--dir', dir, '--json'])).out,
    ).toContain('TWA005');
  });

  it('sprite adds a sheet with directional animations, or the ones given', async () => {
    const dir = await game();
    const r = await run(['art', 'sprite', character, '--name', 'hero', '--frame', '32x32', '--dir', dir, '--json']);
    expect(r.code).toBe(0);
    const hero = JSON.parse(readFileSync(join(dir, 'content/sprites/hero.sprite.json'), 'utf8')) as {
      animations: Record<string, { frames: number[] }>;
    };
    expect(hero.animations['walk_north']?.frames).toEqual([9, 10, 11]);
    const w = await run([
      'art',
      'sprite',
      character,
      '--name',
      'wolf',
      '--frame',
      '32x32',
      '--anims',
      'idle=3;walk=3-5@120',
      '--dir',
      dir,
      '--dry-run',
      '--json',
    ]);
    expect(JSON.parse(w.out)).toMatchObject({
      written: false,
      value: { animations: { walk: { frames: [3, 4, 5], ms: 120 } } },
    });
    expect(existsSync(join(dir, 'content/sprites/wolf.sprite.json'))).toBe(false);
    // Several sheets, one per animation, joined into one image, with an anchor.
    const art = join(dir, 'data', 'src');
    mkdirSync(art, { recursive: true });
    cpSync(creatures, join(art, 'Wolf_Idle.png'));
    cpSync(character, join(art, 'Wolf_Walk.png'));
    const j = await run([
      'art',
      'sprite',
      join(art, 'Wolf_Idle.png'),
      join(art, 'Wolf_Walk.png'),
      '--name',
      'wolf',
      '--frame',
      '32x32',
      '--anchor',
      '0.5,0.6',
      '--directions',
      'south+east,west',
      '--ms',
      '200',
      '--dir',
      dir,
      '--json',
    ]);
    expect(JSON.parse(j.out)).toMatchObject({
      ok: true,
      columns: 3,
      layout: [
        { name: 'idle', firstFrame: 0, rows: 2 },
        { name: 'walk', firstFrame: 6, rows: 4 },
      ],
      value: {
        anchor: { x: 0.5, y: 0.6 },
        animations: {
          idle: { frames: [0, 1, 2], ms: 200 },
          walk: { frames: [6, 7, 8] },
          walk_east: { frames: [6, 7, 8] },
          walk_west: { frames: [9, 10, 11] },
          idle_west: { frames: [3, 4, 5] },
        },
      },
    });
    const joined = readPng(readFileSync(join(dir, 'content/sprites/wolf.png')));
    expect([joined.width, joined.height]).toEqual([96, 192]);
    expect((await run(['validate', dir, '--json'])).code).toBe(0);
    const bad = await run(['art', 'sprite', character, '--name', 'bad', '--frame', '40x40', '--dir', dir, '--json']);
    expect(bad.code).toBe(1);
    expect(bad.out).toContain('TWA004');
  });
});
