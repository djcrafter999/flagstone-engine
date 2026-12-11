import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { demoGameSpec, writeGameFolder } from '@flagstone-engine/testkit';
import { describe, expect, it } from 'vitest';
import { runCli } from '../src/index.ts';

const fixture = fileURLToPath(new URL('../../tiled-import/test/fixtures/village/village.tmj', import.meta.url));

async function run(...argv: string[]): Promise<{ code: number; out: string; err: string; json: () => unknown }> {
  const out: string[] = [];
  const err: string[] = [];
  const result = await runCli(argv, { out: (t) => out.push(t), err: (t) => err.push(t) });
  return { code: result.code, out: out.join(''), err: err.join(''), json: () => JSON.parse(out.join('')) };
}

describe('flagstone import-tiled', () => {
  it('imports a Tiled map into a game, which then validates and renders', async () => {
    const dir = writeGameFolder(demoGameSpec());
    // The demo game already has a tileset called terrain.
    const clash = await run('import-tiled', fixture, '--as', 'village', '--dir', dir, '--json');
    expect(clash.code).toBe(1);
    expect(clash.json()).toMatchObject({
      ok: false,
      problems: expect.arrayContaining([expect.objectContaining({ code: 'TW1069' })]),
    });
    expect(existsSync(join(dir, 'content/maps/village'))).toBe(false);

    const dry = await run('import-tiled', fixture, '--as', 'village', '--dir', dir, '--force', '--dry-run', '--json');
    expect(dry.code).toBe(0);
    expect(existsSync(join(dir, 'content/maps/village'))).toBe(false);

    const r = await run('import-tiled', fixture, '--as', 'village', '--dir', dir, '--force', '--json');
    expect(r.code).toBe(0);
    const report = r.json() as { map: string; tilesets: string[]; written: string[]; warnings: number };
    expect(report.map).toBe('demo:village');
    expect(report.tilesets).toEqual(['demo:terrain', 'demo:props']);
    expect(report.written).toEqual(
      expect.arrayContaining([
        'content/maps/village/map.json',
        'content/maps/village/entities.json',
        'content/maps/village/chunks/0/1_1.json',
        'content/maps/village/chunks/1/0_0.json',
        'content/tilesets/props.tileset.json',
        'content/tilesets/props.png',
      ]),
    );
    expect(report.warnings).toBeGreaterThanOrEqual(7);
    expect(readFileSync(join(dir, 'content/tilesets/terrain.tileset.json'), 'utf8')).toContain('"moveCost": 2');

    expect((await run('validate', dir, '--json')).code).toBe(0);
    expect((await run('map', 'render', 'village', '--dir', dir, '--out', join(dir, 'village.png'))).code).toBe(0);
    expect(existsSync(join(dir, 'village.png'))).toBe(true);
  });

  it('explains a missing --as and a missing file', async () => {
    const dir = writeGameFolder(demoGameSpec());
    const noName = await run('import-tiled', fixture, '--dir', dir, '--json');
    expect(noName.code).toBe(1);
    expect(noName.json()).toMatchObject({ ok: false, error: { code: 'TWC005' } });
    const missing = await run('import-tiled', join(dir, 'nope.tmj'), '--as', 'x', '--dir', dir, '--json');
    expect(missing.code).toBe(1);
    expect(missing.json()).toMatchObject({ problems: [{ code: 'TW1060', message: 'The file does not exist.' }] });
  });
});
