import { cpSync, existsSync, mkdtempSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { connectBot } from '@flagstone-engine/bots';
import { SqliteStorage } from '@flagstone-engine/server';
import { describe, expect, it } from 'vitest';
import { runCli } from '../src/index.ts';
import { adminFilePath } from '../src/server-tools.ts';

const starter = join(dirname(fileURLToPath(import.meta.url)), '../../../examples/starter');

function io() {
  const out: string[] = [];
  const err: string[] = [];
  return {
    io: { out: (t: string) => out.push(t), err: (t: string) => err.push(t) },
    out,
    err,
    json: () => JSON.parse(out.join('')),
  };
}

/** A copy of the starter in a temp folder, so data/ stays out of the repository. */
function game(): string {
  const dir = join(mkdtempSync(join(tmpdir(), 'tw-game-')), 'starter');
  cpSync(starter, dir, { recursive: true, filter: (src) => !src.includes(`${starter}/data`) });
  return dir;
}

/** A fake built client so tests do not depend on the Vite bundle. */
function fakeClientDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'tw-web-'));
  writeFileSync(join(dir, 'index.html'), '<!doctype html><title>t</title>');
  return dir;
}

async function run(args: string[]) {
  const a = io();
  const result = await runCli(args, a.io);
  return { code: result.code, ...a };
}

describe('flagstone db', () => {
  it('migrates a new database, reports nothing to do the second time, and supports --dry-run', async () => {
    const dir = game();
    const dry = await run(['db', 'migrate', dir, '--dry-run', '--json']);
    expect(dry.code).toBe(0);
    expect(dry.json()).toMatchObject({
      ok: true,
      from: 0,
      pending: [
        { version: 1, name: 'initial tables' },
        { version: 2, name: 'edit log' },
        { version: 3, name: 'character IDs are never used again' },
      ],
      applied: [],
    });
    expect(existsSync(join(dir, 'data/starter.db'))).toBe(false);
    const first = await run(['db', 'migrate', dir, '--json']);
    expect(first.json()).toMatchObject({
      ok: true,
      db: join(dir, 'data/starter.db'),
      from: 0,
      to: 3,
      applied: [{ version: 1 }, { version: 2 }, { version: 3 }],
    });
    const again = await run(['db', 'migrate', dir]);
    expect(again.out.join('')).toContain('nothing to do');
  });

  it('backs up a database, to a timestamped file by default', async () => {
    const dir = game();
    const storage = new SqliteStorage({ path: join(dir, 'data/starter.db') });
    storage.kvSet('test', 'k', 42);
    const result = await run(['db', 'backup', dir, '--json']);
    storage.close();
    expect(result.code).toBe(0);
    const backup: string = result.json().backup;
    expect(backup).toMatch(/data\/backups\/starter-\d{4}-\d\d-\d\dT[\d-]+Z\.db$/);
    const copy = new SqliteStorage({ path: backup });
    expect(copy.kvGet('test', 'k')).toBe(42);
    copy.close();
    const explicit = await run(['db', 'backup', dir, '--out', join(dir, 'copy.db')]);
    expect(explicit.code).toBe(0);
    expect(existsSync(join(dir, 'copy.db'))).toBe(true);
  });

  it('fails with codes for a missing database and an unknown subcommand', async () => {
    const dir = game();
    const missing = await run(['db', 'backup', dir, '--db', join(dir, 'nope.db'), '--json']);
    expect(missing.code).toBe(1);
    expect(missing.json()).toMatchObject({ ok: false, error: { code: 'TW1100' } });
    const unknown = await run(['db', 'shrink', dir]);
    expect(unknown.code).toBe(1);
    expect(unknown.err.join('')).toContain('TWC005');
  });
});

describe('flagstone admin and inspect', () => {
  it('reach the running dev server through data/admin.json', async () => {
    const dir = game();
    const none = await run(['inspect', 'players', '--dir', dir, '--json']);
    expect(none.json()).toMatchObject({ ok: false, error: { code: 'TWC010' } });

    const { dev } = await import('../src/dev.ts');
    const d = io();
    const host = await dev(
      { dir, port: 0, host: '127.0.0.1', seed: 1, json: true, db: ':memory:', clientDir: fakeClientDir() },
      d.io,
    );
    if (typeof host === 'number') throw new Error(d.out.join(''));
    try {
      expect(statSync(adminFilePath(dir)).mode & 0o777).toBe(0o600);
      const bot = await connectBot(host.url, { name: 'alice' });
      const players = await run(['inspect', 'players', '--dir', dir, '--json']);
      expect(players.json()).toMatchObject({
        ok: true,
        result: [{ name: 'alice', account: 'alice', online: true, mapId: 'starter:town' }],
      });
      const id = bot.self().id;
      const entity = await run(['inspect', 'entity', String(id), '--dir', dir, '--json']);
      expect(entity.json().result.components['core:name']).toEqual({ name: 'alice' });
      const at = await run(['inspect', 'at', String(bot.self().x), String(bot.self().y), '--dir', dir, '--json']);
      expect(at.json().result.entities.map((e: { id: number }) => e.id)).toEqual([id]);
      const bad = await run(['inspect', 'weather', '--dir', dir]);
      expect(bad.code).toBe(1);
      expect(bad.err.join('')).toContain('TWC013');

      const kick = await run(['admin', 'kick', 'alice', 'bye', '--dir', dir, '--json']);
      expect(kick.json()).toEqual({ ok: true, command: 'kick alice bye', output: 'Kicked alice.' });
      await bot.waitFor(() => bot.closedReason !== null);
      const refused = await run(['admin', 'kick', 'alice', '--dir', dir]);
      expect(refused.code).toBe(1);
      expect(refused.err.join('')).toContain('TWC012 Nobody called alice is online.');
      const help = await run(['admin', 'help', '--dir', dir]);
      expect(help.out.join('')).toContain('shutdown');

      // The endpoint wants the token.
      const response = await fetch(`${host.url}/admin/command`, { method: 'POST', body: '{"line":"save"}' });
      expect(response.status).toBe(403);
    } finally {
      await host.close();
    }
    expect(existsSync(adminFilePath(dir))).toBe(false);
  });
});
