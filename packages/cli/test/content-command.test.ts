import { cpSync, existsSync, mkdtempSync, readFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { runCli } from '../src/index.ts';

const starter = join(dirname(fileURLToPath(import.meta.url)), '../../../examples/starter');

/** A copy of the starter that still resolves its module packages. */
function game(): string {
  const dir = join(mkdtempSync(join(tmpdir(), 'tw-content-')), 'g');
  cpSync(starter, dir, {
    recursive: true,
    filter: (src) => !src.startsWith(join(starter, 'data')) && !src.startsWith(join(starter, 'node_modules')),
  });
  symlinkSync(join(starter, 'node_modules'), join(dir, 'node_modules'));
  return dir;
}

async function run(args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const result = await runCli(args, { out: (t) => out.push(t), err: (t) => err.push(t) });
  return {
    code: result.code,
    out: out.join(''),
    err: err.join(''),
    json: () => JSON.parse(out.join('')) as Record<string, unknown>,
  };
}

describe('flagstone content', () => {
  it('lists content by type, singular names included', async () => {
    const r = await run(['content', 'list', 'npc', '--dir', starter, '--json']);
    expect(r.code).toBe(0);
    const ids = (r.json().content as Record<string, { id: string }[]>).npcs?.map((e) => e.id);
    expect(ids).toEqual(['starter:guildmaster', 'starter:lurker', 'starter:mayor', 'starter:rat', 'starter:trader']);
    const all = await run(['content', 'list', '--dir', starter]);
    expect(all.out).toContain('sprites (');
    expect(all.out).toContain('loot_tables (');
  });

  it('shows one object with defaults filled in', async () => {
    const r = await run(['content', 'show', 'npcs', 'rat', '--dir', starter, '--json']);
    const value = r.json().value as Record<string, unknown>;
    expect(value.name).toBe('Rat');
    expect(value.attackable).toBe(true);
  });

  it('creates a valid skeleton that refers to existing content', async () => {
    const dir = game();
    const r = await run(['content', 'new', 'npc', 'wolf', '--dir', dir, '--json']);
    expect(r.code).toBe(0);
    const written = JSON.parse(readFileSync(join(dir, 'content/npcs/wolf.json'), 'utf8')) as Record<string, unknown>;
    expect(written.name).toBe('Wolf');
    expect(written.sprite).toMatch(/^starter:/);
    const again = await run(['content', 'new', 'npc', 'wolf', '--dir', dir, '--json']);
    expect((again.json().error as { code: string }).code).toBe('TWC035');
  });

  it('copies with --from and merges --set', async () => {
    const dir = game();
    const r = await run([
      'content',
      'new',
      'npcs',
      'wolf',
      '--from',
      'rat',
      '--set',
      '{"name":"Wolf","xp":40}',
      '--dir',
      dir,
      '--json',
    ]);
    expect(r.code).toBe(0);
    const value = r.json().value as Record<string, unknown>;
    expect(value).toMatchObject({ name: 'Wolf', xp: 40, sprite: 'starter:rat', loot: 'starter:rat' });
  });

  it('removes a new file that has errors and prints them', async () => {
    const dir = game();
    const r = await run([
      'content',
      'new',
      'npc',
      'wolf',
      '--set',
      '{"sprite":"starter:nope"}',
      '--dir',
      dir,
      '--json',
    ]);
    expect(r.code).toBe(1);
    expect((r.json().problems as { code: string }[]).map((p) => p.code)).toContain('TW1212');
    expect(existsSync(join(dir, 'content/npcs/wolf.json'))).toBe(false);
  });

  it('writes nothing with --dry-run', async () => {
    const dir = game();
    const r = await run(['content', 'new', 'item', 'pelt', '--dry-run', '--dir', dir, '--json']);
    expect(r.json()).toMatchObject({ written: false, value: { name: 'Pelt' } });
    expect(existsSync(join(dir, 'content/items/pelt.json'))).toBe(false);
  });

  it('fails with a fix for unknown types and IDs', async () => {
    const type = await run(['content', 'list', 'potions', '--dir', starter, '--json']);
    expect((type.json().error as { code: string }).code).toBe('TWC033');
    const id = await run(['content', 'show', 'npcs', 'wolf', '--dir', starter, '--json']);
    expect(id.json().error).toMatchObject({ code: 'TWC034' });
  });
});
