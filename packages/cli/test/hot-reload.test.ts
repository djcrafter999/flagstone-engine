import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { reloadGame } from '@flagstone-engine/server';
import { startGame } from '@flagstone-engine/testkit';
import { describe, expect, it } from 'vitest';
import { dev } from '../src/dev.ts';
import { runCli } from '../src/index.ts';

const quiet = { out: () => undefined, err: () => undefined };

async function newGame(): Promise<string> {
  const dir = join(mkdtempSync(join(tmpdir(), 'tw-reload-')), 'g');
  expect((await runCli(['new', dir], quiet)).code).toBe(0);
  return dir;
}

function fakeClientDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'tw-web-'));
  writeFileSync(join(dir, 'index.html'), '<!doctype html><title>t</title>');
  return dir;
}

const edit = (file: string, change: (text: string) => string): void =>
  writeFileSync(file, change(readFileSync(file, 'utf8')));

describe('hot reload', () => {
  it('swaps content, scripts and tiles into a running world', async () => {
    const dir = await newGame();
    const world = await startGame(dir);
    try {
      const npc = world.server.modules.use('npc');
      expect(npc.npc('g:rat')?.name).toBe('Rat');
      edit(join(dir, 'content/npcs/rat.json'), (t) => t.replace('"Rat"', '"Big Rat"'));
      edit(join(dir, 'scripts/potions.ts'), (t) => t.replace('heal(user, 30)', 'heal(user, 40)'));
      // A tile on the town road becomes water.
      const map = await runCli(['map', 'rect', 'town', '8', '9', '1', '1', '6', '--dir', dir], quiet);
      expect(map.code).toBe(0);
      const result = await reloadGame(world.server, dir, ['scripts/potions.ts']);
      expect(result.problems).toEqual([]);
      expect(result.applied).toEqual(expect.arrayContaining(['npcs', 'scripts', '1 tile(s) of g:town']));
      expect(result.restart).toEqual([]);
      expect(npc.npc('g:rat')?.name).toBe('Big Rat');
      const town = world.server.world.instances.list().find((i) => i.mapId === 'g:town');
      expect(town?.tileAt(8, 9, 0, 'ground')).toBe(6);

      edit(join(dir, 'content/maps/town/entities.json'), (t) => t.replace('"x": 6', '"x": 7'));
      const moved = await reloadGame(world.server, dir);
      expect(moved.restart).toEqual([]);
      expect(moved.applied).toContain('entities of g:town');

      edit(join(dir, 'content/npcs/rat.json'), (t) =>
        t.replace('"mygame:rat"', '"g:nope"').replace('"g:rat"', '"g:nope"'),
      );
      const broken = await reloadGame(world.server, dir);
      expect(broken.problems.map((p) => p.code)).toContain('TW1212');
      expect(npc.npc('g:rat')?.name).toBe('Big Rat');
    } finally {
      world.close();
    }
  }, 60_000);

  it('dev watches the folder, reports reloads and tells pages to reload', async () => {
    const dir = await newGame();
    const out: string[] = [];
    const host = await dev(
      { dir, port: 0, host: '127.0.0.1', seed: 1, json: true, db: ':memory:', clientDir: fakeClientDir() },
      { out: (t) => out.push(t), err: () => undefined },
    );
    if (typeof host === 'number') throw new Error(`dev failed: ${out.join('')}`);
    try {
      const events = await fetch(`${host.url}/dev/events`);
      const reader = events.body?.getReader();
      edit(join(dir, 'content/items/items.json'), (t) => t.replace('"Rat Tail"', '"Long Tail"'));
      const deadline = Date.now() + 10_000;
      while (!out.join('').includes('"event":"reload"') && Date.now() < deadline)
        await new Promise((r) => setTimeout(r, 50));
      const line = out.find((l) => l.includes('"event":"reload"')) ?? '';
      expect(JSON.parse(line)).toMatchObject({ applied: ['items'], restart: [], errors: [] });
      const content = (await (await fetch(`${host.url}/game/content.json`)).json()) as {
        content: { items: Record<string, { name: string }> };
      };
      expect(content.content.items['g:rat_tail']?.name).toBe('Long Tail');
      let stream = '';
      while (!stream.includes('event: reload') && reader !== undefined) {
        const chunk = await reader.read();
        if (chunk.done) break;
        stream += new TextDecoder().decode(chunk.value);
      }
      expect(stream).toContain('event: reload');
      await reader?.cancel();
    } finally {
      await host.close();
    }
  }, 60_000);

  it('dev applies placed entity changes live, so a new spawner has its NPCs', async () => {
    const dir = await newGame();
    const out: string[] = [];
    const host = await dev(
      { dir, port: 0, host: '127.0.0.1', seed: 1, json: true, db: ':memory:', clientDir: fakeClientDir() },
      { out: (t) => out.push(t), err: () => undefined },
    );
    if (typeof host === 'number') throw new Error(`dev failed: ${out.join('')}`);
    try {
      const placed = await runCli(
        [
          'map',
          'place',
          'town',
          'npc_spawner',
          '4',
          '14',
          '--id',
          'rats',
          '--props',
          '{"npc":"g:rat","count":3,"radius":0}',
          '--dir',
          dir,
        ],
        quiet,
      );
      expect(placed.code).toBe(0);
      const deadline = Date.now() + 10_000;
      while (!out.some((l) => l.includes('entities of g:town'))) {
        if (Date.now() > deadline) throw new Error(`no reload: ${out.join('')}`);
        await new Promise((r) => setTimeout(r, 50));
      }
      const line = out.find((l) => l.includes('"event":"reload"')) ?? '';
      expect(JSON.parse(line)).toMatchObject({
        applied: ['entities of g:town'],
        restarted: [],
        restart: [],
        errors: [],
      });
      // The spawner's rats are in the running world (one per tile; the others stand next to it).
      const at: string[] = [];
      await runCli(['inspect', 'at', '4', '14', '--dir', dir, '--json'], {
        out: (t) => at.push(t),
        err: () => undefined,
      });
      expect(JSON.parse(at.join(''))).toMatchObject({
        result: { entities: [{ components: { 'npc:npc': { id: 'g:rat' } } }] },
      });
    } finally {
      await host.close();
    }
  }, 60_000);
});
