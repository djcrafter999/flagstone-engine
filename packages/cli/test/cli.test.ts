import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { runCli } from '../src/index.ts';

const starter = join(dirname(fileURLToPath(import.meta.url)), '../../../examples/starter');

function io() {
  const out: string[] = [];
  const err: string[] = [];
  return { io: { out: (t: string) => out.push(t), err: (t: string) => err.push(t) }, out, err };
}

/** A fake built client so tests do not depend on the Vite bundle. */
function fakeClientDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'tw-web-'));
  writeFileSync(join(dir, 'index.html'), '<!doctype html><title>t</title>');
  return dir;
}

describe('flagstone CLI', () => {
  it('prints usage for --help and fails without a command', async () => {
    const a = io();
    expect((await runCli(['--help'], a.io)).code).toBe(0);
    expect(a.out.join('')).toContain('flagstone <command>');
    expect((await runCli([], io().io)).code).toBe(1);
  });

  it('reports unknown commands with a code, as JSON when asked', async () => {
    const a = io();
    expect((await runCli(['fly', '--json'], a.io)).code).toBe(1);
    expect(JSON.parse(a.out.join(''))).toMatchObject({ ok: false, error: { code: 'TWC001' } });
  });

  it('checks screenshot options before starting anything', async () => {
    for (const args of [
      ['--as', 'x'],
      ['--size', 'big'],
      ['--wait-ms', '-5'],
      ['--time', 'midnight'],
    ]) {
      const a = io();
      expect((await runCli(['screenshot', 'examples/starter', ...args, '--json'], a.io)).code).toBe(1);
      expect(JSON.parse(a.out.join(''))).toMatchObject({ ok: false, error: { code: 'TWC005' } });
    }
  });

  it('rejects a bad port', async () => {
    const a = io();
    expect((await runCli(['dev', '--port', 'abc'], a.io)).code).toBe(1);
    expect(a.err.join('')).toContain('TWC005');
  });
});

describe('flagstone dev', () => {
  it('starts the starter game and reports its URL as JSON', async () => {
    const { dev } = await import('../src/dev.ts');
    const a = io();
    const result = await dev(
      { dir: starter, port: 0, host: '127.0.0.1', seed: 1, json: true, db: ':memory:', clientDir: fakeClientDir() },
      a.io,
    );
    if (typeof result === 'number') throw new Error(a.out.join('') + a.err.join(''));
    try {
      const line = JSON.parse(a.out.join(''));
      expect(line).toMatchObject({ ok: true, game: 'starter', url: result.url });
      expect(await (await fetch(`${result.url}/health`)).json()).toMatchObject({ game: 'starter' });
    } finally {
      await result.close();
    }
  });

  it('refuses an invalid game and lists every problem', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tw-bad-'));
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'flagstone.config.ts'), 'export default { id: "Bad Id", tileSize: 0 };\n');
    const { dev } = await import('../src/dev.ts');
    const a = io();
    const code = await dev({ dir, port: 0, host: '127.0.0.1', seed: 1, json: true, clientDir: fakeClientDir() }, a.io);
    expect(code).toBe(1);
    const report = JSON.parse(a.out.join(''));
    expect(report.ok).toBe(false);
    expect(report.problems.length).toBeGreaterThan(3);
    expect(report.problems[0]).toMatchObject({ code: 'TW1001', file: 'flagstone.config.ts' });
  });

  it('explains a missing config and a missing client build', async () => {
    const { dev } = await import('../src/dev.ts');
    const a = io();
    expect(
      await dev({ dir: tmpdir(), port: 0, host: '127.0.0.1', seed: 1, json: false, clientDir: fakeClientDir() }, a.io),
    ).toBe(1);
    expect(a.err.join('')).toContain('TW1009');
    const b = io();
    expect(
      await dev({ dir: starter, port: 0, host: '127.0.0.1', seed: 1, json: false, clientDir: tmpdir() }, b.io),
    ).toBe(1);
    expect(b.err.join('')).toContain('TWC002');
  });
});
