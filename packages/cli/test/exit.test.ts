import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

// Issue #71: `flagstone build` printed its result and then never exited on
// Node 24.11. These run the real binary in a fresh Node process.
const here = dirname(fileURLToPath(import.meta.url));
const bin = join(here, '../dist/bin.js');
const exitFlags = join(here, '../dist/exit-flags.js');
const template = join(here, '../../../examples/template');
// Own folder: test files run in parallel and afterAll removes only this one (#63).
const tmp = join(here, '.tmp', 'exit');
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe('the binary exits', () => {
  it('flagstone build of a game with modules exits within 60 s', () => {
    mkdirSync(tmp, { recursive: true });
    const out = join(mkdtempSync(join(tmp, 'build-')), 'client');
    const r = spawnSync(process.execPath, [bin, 'build', template, '--out', out], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 60_000,
      killSignal: 'SIGKILL',
    });
    expect(r.error?.message, 'the process was killed after 60 s').toBeUndefined();
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toContain('Built the browser client');
  }, 90_000);

  it('turns off the V8 compilers whose background jobs can block process.exit', () => {
    // Without TurboFan, a hot function would reach Maglev if it were on.
    const script = [
      'const f = (a, b) => a * b + a;',
      'let s = 0; for (let i = 0; i < 2e6; i++) s += f(i, 2);',
      'console.log(JSON.stringify({ maglev: %ActiveTierIsMaglev(f), s: s > 0 }));',
    ].join('\n');
    const run = (preload: string[]) =>
      spawnSync(process.execPath, ['--allow-natives-syntax', '--no-turbofan', ...preload, '-e', script], {
        encoding: 'utf8',
      });
    const without = run([]);
    expect(without.status, without.stderr).toBe(0);
    // Maglev is on by default from Node 24 (the floor, decision 0065); Node 22 does not tier up to it here.
    const major = Number(process.versions.node.split('.')[0]);
    expect(JSON.parse(without.stdout)).toEqual({ maglev: major >= 24, s: true });
    const withFlags = run(['--import', pathToFileURL(exitFlags).href]);
    expect(withFlags.status, withFlags.stderr).toBe(0);
    expect(JSON.parse(withFlags.stdout)).toEqual({ maglev: false, s: true });
  });
});
