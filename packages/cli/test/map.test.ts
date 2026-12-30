import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { demoGameSpec, writeGameFolder } from '@flagstone-engine/testkit';
import { PNG } from 'pngjs';
import { describe, expect, it } from 'vitest';
import { runCli } from '../src/index.ts';

const here = fileURLToPath(new URL('.', import.meta.url));
/** After an intended visual change: `UPDATE_GOLDEN=1 pnpm test`, look at the PNG, commit it. */
const updateGolden = process.env.UPDATE_GOLDEN === '1';

async function run(...argv: string[]): Promise<{ code: number; out: string; err: string; json: () => unknown }> {
  const out: string[] = [];
  const err: string[] = [];
  const result = await runCli(argv, { out: (t) => out.push(t), err: (t) => err.push(t) });
  return { code: result.code, out: out.join(''), err: err.join(''), json: () => JSON.parse(out.join('')) };
}

describe('flagstone validate', () => {
  it('reports all 10 seeded mistakes with codes and locations', async () => {
    const r = await run('validate', join(here, 'fixtures/ten-mistakes'), '--json');
    expect(r.code).toBe(1);
    const report = r.json() as {
      errors: number;
      problems: { code: string; file?: string; line?: number; path: string; fix: string }[];
    };
    const found = report.problems.map((p) => [p.code, p.file, p.line, p.path]);
    expect(found).toEqual(
      expect.arrayContaining([
        // config: player sprite misspelt (a TypeScript file, so the JSON pointer is the location)
        ['TW1007', 'flagstone.config.ts', undefined, '/player/sprite'],
        // prefab field of the wrong type
        ['TW1001', 'content/prefabs/hut.prefab.json', 2, '/width'],
        // animation frame beyond the sheet
        ['TW1026', 'content/sprites/hero.sprite.json', 15, '/animations/walk/frames/1'],
        // map lists a misspelt tileset
        ['TW1003', 'content/maps/cave/map.json', 5, '/tilesets/0'],
        // tile ID beyond the map's tilesets: row 6 of the chunk is line 10
        ['TW1004', 'content/maps/town/chunks/0/0_0.json', 10, '/layers/ground/6/7'],
        // stairs to a floor the map does not have
        ['TW1021', 'content/maps/town/entities.json', 9, '/0/props/to/floor'],
        // portal to an unknown map
        ['TW1020', 'content/maps/town/entities.json', 20, '/1/props/to/map'],
        // misspelt entity type
        ['TW1017', 'content/maps/town/entities.json', 34, '/3/type'],
        // duplicate entity ID
        ['TW1022', 'content/maps/town/entities.json', 39, '/4/id'],
        // broken JSON
        ['TW1012', 'content/maps/town/chunks/1/0_0.json', 4, '/'],
      ]),
    );
    expect(report.errors).toBe(10);
    expect(report.problems).toHaveLength(10);
    const fixes = report.problems.map((p) => p.fix);
    expect(fixes).toContain("Did you mean 'demo:hero'?");
    expect(fixes).toContain("Did you mean 'demo:terrain'?");
    expect(fixes).toContain("Did you mean 'spawn_point'?");
  });

  it('passes a valid project and prints a summary', async () => {
    const r = await run('validate', writeGameFolder(demoGameSpec()));
    expect(r).toMatchObject({ code: 0, out: '0 error(s), 0 warning(s).\n' });
  });

  it('passes the starter game', async () => {
    const starter = join(here, '../../../examples/starter');
    expect((await run('validate', starter, '--json')).json()).toMatchObject({ ok: true, errors: 0, warnings: 0 });
  });

  it('explains that a config with inline maps is no longer read', async () => {
    const dir = writeGameFolder(demoGameSpec());
    writeFileSync(join(dir, 'flagstone.config.ts'), 'export default { id: "old", maps: [] };\n');
    expect((await run('validate', dir, '--json')).json()).toMatchObject({ ok: false, problems: [{ code: 'TW1032' }] });
  });
});

describe('flagstone map', () => {
  it('builds a map step by step and reports each change', async () => {
    const dir = writeGameFolder(demoGameSpec());
    const d = ['--dir', dir, '--json'];
    expect((await run('map', 'new', 'field', '--size', '12x8', '--fill', 'terrain/0', ...d)).json()).toMatchObject({
      ok: true,
      written: ['content/maps/field/chunks/0/0_0.json', 'content/maps/field/map.json'],
    });
    expect((await run('map', 'rect', 'field', '2', '2', '5', '4', 'terrain/1', '--outline', ...d)).code).toBe(0);
    expect((await run('map', 'fill', 'field', 'terrain/2', '--at', '3,3', ...d)).code).toBe(0);
    expect((await run('map', 'line', 'field', '0', '7', '11', '7', 'terrain/3', ...d)).code).toBe(0);
    expect((await run('map', 'stamp', 'field', 'hut', '8', '1', ...d)).code).toBe(0);
    expect((await run('map', 'place', 'field', 'spawn_point', '1', '1', ...d)).json()).toMatchObject({
      summary: "Placed spawn_point 'spawn_point_1' on demo:field at (1, 1).",
    });
    const ascii = (await run('map', 'ascii', 'field', ...d)).json() as { rows: string[] };
    expect(ascii.rows).toEqual([
      '............',
      '.S......###.',
      '..#####.#.#.',
      '..#...#.....',
      '..#...#.....',
      '..#####.....',
      '............',
      '............',
    ]);
    const tiles = (await run('map', 'ascii', 'field', '--layer', 'ground', '--region', '1,5,3,3', ...d)).json();
    expect(tiles).toEqual({
      ok: true,
      map: 'demo:field',
      rows: ['122', '111', '333'],
      legend: { '1': '1 (demo:terrain/0)', '2': '2 (demo:terrain/1)', '3': '4 (demo:terrain/3)' },
    });
    const check = (await run('map', 'check', 'field', ...d)).json() as { problems: { code: string }[] };
    expect(check.problems.map((p) => p.code)).toEqual(['TW1053']);
    expect((await run('map', 'check', 'field', '--strict', ...d)).code).toBe(1);
    expect((await run('map', 'info', 'field', ...d)).json()).toMatchObject({
      width: 12,
      height: 8,
      tilesets: [{ id: 'demo:terrain', firstGid: 1, count: 4 }],
      entities: [{ id: 'spawn_point_1', type: 'spawn_point', x: 1, y: 1, floor: 0 }],
    });
    expect((await run('map', 'remove', 'field', 'spawn_point_1', ...d)).code).toBe(0);
    expect(existsSync(join(dir, 'content/maps/field/entities.json'))).toBe(false); // no entities, no file
  });

  it('does nothing on --dry-run', async () => {
    const dir = writeGameFolder(demoGameSpec());
    const r = await run('map', 'new', 'field', '--size', '4x4', '--dry-run', '--dir', dir, '--json');
    expect(r.json()).toMatchObject({
      ok: true,
      dryRun: true,
      written: expect.arrayContaining(['content/maps/field/map.json']),
    });
    expect(existsSync(join(dir, 'content/maps/field'))).toBe(false);
  });

  it('runs a map script with a MapBuilder', async () => {
    const dir = writeGameFolder(demoGameSpec());
    const script = join(dir, 'build-field.ts');
    writeFileSync(
      script,
      [
        "import type { MapBuilder } from '@flagstone-engine/schema';",
        'export default (b: MapBuilder): string => {',
        "  const m = b.newMap('field', { width: 6, height: 6, tilesets: ['demo:terrain'] });",
        "  m.fill('terrain/0').room(1, 1, 4, 4, { floor: 'terrain/2', wall: 'terrain/1', doors: [{ x: 2, y: 4 }] });",
        "  m.place({ id: 'start', type: 'spawn_point', x: 0, y: 0 });",
        "  return 'Built the field.';",
        '};',
      ].join('\n'),
    );
    const r = await run('map', 'script', script, '--dir', dir, '--json');
    expect(r.json()).toMatchObject({ ok: true, summary: 'Built the field.' });
    expect((await run('map', 'check', 'field', '--dir', dir, '--strict')).code).toBe(0);
  });

  it('reports content mistakes with codes, and nothing is written', async () => {
    const dir = writeGameFolder(demoGameSpec());
    const r = await run('map', 'fill', 'town', 'terain/0', '--dir', dir, '--json');
    expect(r.code).toBe(1);
    expect(r.json()).toMatchObject({ ok: false, problems: [{ code: 'TW1047' }] });
    const bad = await run('map', 'rect', 'town', '1', '1', 'x', '2', '1', '--dir', dir);
    expect(bad.code).toBe(1);
    expect(bad.err).toContain('TWC005');
    expect((await run('map', 'info', 'tonw', '--dir', dir, '--json')).json()).toMatchObject({
      ok: false,
      problems: [{ code: 'TW1041', fix: "Did you mean 'demo:town'?" }],
    });
  });

  it('renders a map to PNG matching the golden image', async () => {
    const dir = writeGameFolder(demoGameSpec());
    const d = ['--dir', dir];
    await run('map', 'new', 'field', '--size', '8x6', '--floors', '0', '--fill', 'terrain/0', ...d);
    await run('map', 'rect', 'field', '1', '1', '4', '3', 'terrain/1', '--outline', ...d);
    await run('map', 'stamp', 'field', 'hut', '5', '3', ...d);
    await run('map', 'rect', 'field', '5', '3', '2', '1', 'terrain/3', '--layer', 'roof', ...d);
    await run('map', 'place', 'field', 'spawn_point', '0', '0', ...d);
    const out = join(dir, 'field.png');
    expect((await run('map', 'render', 'field', '--out', out, '--scale', '2', ...d)).code).toBe(0);
    const actual = PNG.sync.read(readFileSync(out));
    expect([actual.width, actual.height]).toEqual([8 * 16 * 2, 6 * 16 * 2]);
    const golden = join(here, 'golden/map-render-field.png');
    if (updateGolden || !existsSync(golden)) {
      if (!updateGolden) throw new Error('Golden image missing. Run UPDATE_GOLDEN=1 pnpm test to create it.');
      mkdirSync(join(here, 'golden'), { recursive: true });
      writeFileSync(golden, readFileSync(out));
      return;
    }
    const expected = PNG.sync.read(readFileSync(golden));
    expect([expected.width, expected.height]).toEqual([actual.width, actual.height]);
    let differing = 0;
    for (let i = 0; i < actual.data.length; i++) if (actual.data[i] !== expected.data[i]) differing++;
    expect(differing, 'pixels differ from the golden image').toBe(0);
    const newFolder = join(dir, 'data/new/field.png');
    expect((await run('map', 'render', 'field', '--out', newFolder, '--scale', '2', ...d)).code).toBe(0);
    expect(readFileSync(newFolder).equals(readFileSync(out))).toBe(true);
    const noRoof = join(dir, 'field-noroof.png');
    await run('map', 'render', 'field', '--out', noRoof, '--no-roofs', ...d);
    expect(readFileSync(noRoof).equals(readFileSync(out))).toBe(false);
  });
});
