import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runCli } from '../src/index.ts';

function io() {
  const out: string[] = [];
  return { io: { out: (t: string) => out.push(t), err: (t: string) => out.push(t) }, out };
}

describe('flagstone capture', () => {
  it('needs a script, and says how to write one when it does not load', async () => {
    const a = io();
    expect((await runCli(['capture', '--json'], a.io)).code).toBe(1);
    expect(JSON.parse(a.out.join(''))).toMatchObject({ ok: false, error: { code: 'TWC005' } });

    const dir = mkdtempSync(join(tmpdir(), 'tw-capture-'));
    const script = join(dir, 'bad.ts');
    writeFileSync(script, 'export const walk = async () => {};\n');
    for (const path of [script, join(dir, 'missing.ts')]) {
      const b = io();
      expect((await runCli(['capture', path, dir, '--json'], b.io)).code).toBe(1);
      expect(JSON.parse(b.out.join(''))).toMatchObject({
        ok: false,
        error: { code: 'TWC043', fix: expect.stringContaining('export const walk = capture') },
      });
    }
  });

  it('checks its options', async () => {
    for (const args of [
      ['x.ts', '--as', 'a'],
      ['x.ts', '--size', 'big'],
      ['x.ts', '--timeout-ms', '0'],
    ]) {
      const a = io();
      expect((await runCli(['capture', ...args, '--json'], a.io)).code).toBe(1);
      expect(JSON.parse(a.out.join(''))).toMatchObject({ ok: false, error: { code: 'TWC005' } });
    }
  });
});
