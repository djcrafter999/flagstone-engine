import { mkdtempSync, readFileSync } from 'node:fs';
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

describe('flagstone schema', () => {
  it('lists core and module schemas for a game', async () => {
    const r = await run(['schema', '--dir', starter, '--json']);
    expect(r.code).toBe(0);
    const names = (JSON.parse(r.out) as { schemas: { name: string }[] }).schemas.map((s) => s.name);
    expect(names).toEqual(
      expect.arrayContaining(['config', 'sprite', 'entities', 'content/items', 'content/npcs', 'modules/stats.config']),
    );
  });

  it('describes only core formats outside a game', async () => {
    const r = await run(['schema', '--dir', mkdtempSync(join(tmpdir(), 'tw-empty-')), '--json']);
    const names = (JSON.parse(r.out) as { schemas: { name: string }[] }).schemas.map((s) => s.name);
    expect(names).toEqual(['config', 'tileset', 'sprite', 'prefab', 'map', 'chunk', 'entities']);
  });

  it('prints one schema, with module entity props in entities', async () => {
    const r = await run(['schema', 'entities', '--dir', starter]);
    expect(r.code).toBe(0);
    const text = r.out;
    expect(text).toContain('"npc_spawner"');
    expect(text).toContain('"portal"');
  });

  it('marks reference fields with the content type they point at', async () => {
    const r = await run(['schema', 'npcs', '--dir', starter]);
    expect(r.code).toBe(0);
    expect(r.out).toContain('"x-flagstone-ref": "sprites"');
    expect(r.out).toContain('"x-flagstone-ref": "loot_tables"');
  });

  it('accepts a content type by its short name, and lets arrays carry ids', async () => {
    const r = await run(['schema', 'items', '--dir', starter, '--json']);
    const body = JSON.parse(r.out) as { name: string; schema: { anyOf: { items?: { required?: string[] } }[] } };
    expect(body.name).toBe('content/items');
    expect(body.schema.anyOf[1]?.items?.required).toContain('id');
  });

  it('writes every schema with --out', async () => {
    const out = mkdtempSync(join(tmpdir(), 'tw-schemas-'));
    const r = await run(['schema', '--dir', starter, '--out', out, '--json']);
    expect(r.code).toBe(0);
    const stats = JSON.parse(readFileSync(join(out, 'modules', 'stats.config.schema.json'), 'utf8')) as {
      properties: Record<string, unknown>;
    };
    expect(Object.keys(stats.properties)).toContain('xpCurve');
  });

  it('fails with a list of names for an unknown schema', async () => {
    const r = await run(['schema', 'nope', '--dir', starter, '--json']);
    expect(r.code).toBe(1);
    const body = JSON.parse(r.out) as { error: { code: string; fix: string } };
    expect(body.error.code).toBe('TWC031');
    expect(body.error.fix).toContain('content/npcs');
  });
});
