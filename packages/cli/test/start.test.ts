import { cpSync, existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { connectBot } from '@flagstone-engine/bots';
import { SqliteStorage } from '@flagstone-engine/server';
import { describe, expect, it } from 'vitest';
import { runCli } from '../src/index.ts';
import { startOptions } from '../src/production.ts';

const starter = join(dirname(fileURLToPath(import.meta.url)), '../../../examples/starter');

function game(): string {
  const dir = join(mkdtempSync(join(tmpdir(), 'tw-start-')), 'starter');
  cpSync(starter, dir, { recursive: true, filter: (src) => !src.includes(`${starter}/data`) });
  return dir;
}

function io() {
  const out: string[] = [];
  const err: string[] = [];
  return { io: { out: (t: string) => out.push(t), err: (t: string) => err.push(t) }, out, err };
}

describe('flagstone start', () => {
  it('reads options, with $PORT as the default port', () => {
    expect(startOptions(['g', '--trust-proxy'], { PORT: '8080' })).toMatchObject({
      dir: 'g',
      port: 8080,
      host: '127.0.0.1',
      trustProxy: true,
    });
    expect(startOptions(['--port', '9000'], { PORT: '8080' }).port).toBe(9000);
    expect(() => startOptions(['--port', 'x'], {})).toThrow(/--port/);
  });

  it('refuses to start without a built client and says how to build one', async () => {
    const dir = game();
    const a = io();
    const result = await runCli(['start', dir, '--port', '0', '--json'], a.io);
    expect(result.code).toBe(1);
    expect(JSON.parse(a.out.join(''))).toMatchObject({ ok: false, error: { code: 'TWC042' } });
  });

  it('serves a built game in production mode, plays over WebSockets and saves when stopped', async () => {
    const dir = game();
    // A stand-in for `flagstone build` (which runs Vite; client-bundle tests cover it).
    const client = join(dir, 'dist/client');
    cpSync(join(dirname(fileURLToPath(import.meta.url)), '../dist-web'), client, { recursive: true });
    const built = existsSync(join(client, 'index.html'));
    if (!built) writeFileSync(join(client, 'index.html'), '<!doctype html>');
    const a = io();
    const result = await runCli(['start', dir, '--port', '0', '--json'], a.io);
    if (!('running' in result)) throw new Error(a.out.join('') + a.err.join(''));
    const host = result.running;
    const started = a.out.map((l) => JSON.parse(l)).find((l) => l.msg === 'started');
    expect(started).toMatchObject({ level: 'info', msg: 'started', game: 'starter' });
    try {
      const health = (await (await fetch(`${host.url}/health`)).json()) as { mode: string };
      expect(health.mode).toBe('production');
      expect((await fetch(`${host.url}/dev/events`)).status).toBe(404);
      expect((await fetch(`${host.url}/%E0%A4%A`)).status).toBe(400);
      const page = await fetch(`${host.url}/`);
      expect(page.status).toBe(200);
      if (built) expect(await page.text()).toContain('<title>Flagstone Starter</title>');
      const bot = await connectBot(host.url, { name: 'alice' });
      await bot.intent('core:step', { dir: 'south' }).catch(() => {});
      bot.close();
    } finally {
      await host.close();
    }
    // The character was saved on the way out.
    const storage = new SqliteStorage({ path: join(dir, 'data/starter.db') });
    try {
      expect(storage.accountByName('alice')).toBeDefined();
    } finally {
      storage.close();
    }
  });
});
