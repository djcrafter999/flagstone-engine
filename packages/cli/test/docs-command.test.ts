import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { runCli } from '../src/index.ts';

const starter = join(dirname(fileURLToPath(import.meta.url)), '../../../examples/starter');

async function run(args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const result = await runCli(args, { out: (t) => out.push(t), err: (t) => err.push(t) });
  return { code: result.code, out: out.join(''), err: err.join('') };
}

describe('flagstone docs', () => {
  it("prints a module's server API with exact types", async () => {
    const r = await run(['docs', 'module', 'stats', '--dir', starter]);
    expect(r.out).toContain("Server API: ctx.use('stats')");
    expect(r.out).toMatch(/resource\(entity: EntityId, name: string\): \{\s+current: number;/);
  });

  it('lists each variant of a union of objects under its own label', async () => {
    const r = await run(['docs', 'module', 'skills', '--dir', starter]);
    expect(r.out).toContain('shape{type="circle"}.radius: integer 1..10, required');
    expect(r.out).toContain('effects[]{heal}.heal: number >= 0, required');
    // Map subcommands take --help too.
    const help = await run(['map', 'place', '--help']);
    expect(help.code).toBe(0);
    expect(help.out).toContain('place');
  });

  it('lists topics and the game', async () => {
    const r = await run(['docs', '--dir', starter]);
    expect(r.code).toBe(0);
    expect(r.out).toContain('Game starter');
    expect(r.out).toContain('module <id>');
  });

  it('documents config fields with types, defaults and descriptions', async () => {
    const r = await run(['docs', 'config', '--dir', starter]);
    expect(r.out).toMatch(/tickRate: integer 1\.\.120, default 20/);
    expect(r.out).toContain('Pixel size of a square tile');
  });

  it('lists module content types and entity types in a game', async () => {
    const content = await run(['docs', 'content', '--dir', starter, '--json']);
    const body = JSON.parse(content.out) as { types: { name: string; module: string }[] };
    expect(body.types.map((t) => `${t.module}/${t.name}`)).toEqual(
      expect.arrayContaining(['inventory/items', 'inventory/loot_tables', 'npc/npcs']),
    );
    const entities = await run(['docs', 'entities', '--dir', starter]);
    expect(entities.out).toContain('npc_spawner (npc)');
    expect(entities.out).toContain('portal (core)');
  });

  it('shows one module: config, intents, events and its README', async () => {
    const r = await run(['docs', 'module', 'inventory', '--dir', starter]);
    expect(r.code).toBe(0);
    expect(r.out).toContain('bagSlots: integer 1..200, default 20');
    expect(r.out).toContain('inventory:pickUp');
    expect(r.out).toContain('inventory:itemAdded');
    expect(r.out).toContain('# inventory');
  });

  it('shows the modules a game can still enable', async () => {
    const empty = mkdtempSync(join(tmpdir(), 'tw-empty-'));
    const r = await run(['docs', 'modules', '--dir', empty, '--json']);
    const body = JSON.parse(r.out) as { enabled: unknown[]; available: { id: string }[] };
    expect(body.enabled).toEqual([]);
    expect(body.available.map((m) => m.id)).toEqual(expect.arrayContaining(['stats', 'npc', 'chat']));
  });

  it('documents every command and every error code', async () => {
    const cli = await run(['docs', 'cli']);
    expect(cli.out).toContain('flagstone map');
    expect(cli.out).toContain('flagstone schema');
    const one = await run(['docs', 'errors', 'tw1004', '--json']);
    expect(Object.keys((JSON.parse(one.out) as { codes: object }).codes)).toEqual(['TW1004']);
    const area = await run(['docs', 'errors', 'storage']);
    expect(area.out).toContain('TW1103');
  });

  it('fails with a fix for an unknown topic, module or code', async () => {
    for (const args of [
      ['docs', 'nope'],
      ['docs', 'module', 'nope', '--dir', starter],
      ['docs', 'errors', 'TW9999'],
    ]) {
      const r = await run([...args, '--json']);
      expect(r.code).toBe(1);
      expect((JSON.parse(r.out) as { error: { code: string } }).error.code).toBe('TWC032');
    }
  });
});
