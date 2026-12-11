import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// M5 acceptance: the edit loop stays fast. Each check runs the real binary
// in a fresh Node process, so start-up and loading the game count.
const here = dirname(fileURLToPath(import.meta.url));
const bin = join(here, '../dist/bin.js');
const starter = join(here, '../../../examples/starter');
const template = join(here, '../../../examples/template');

function timed(args: string[]): { ms: number; status: number | null; out: string } {
  const start = performance.now();
  const r = spawnSync(process.execPath, [bin, ...args], { encoding: 'utf8' });
  return { ms: performance.now() - start, status: r.status, out: r.stdout + r.stderr };
}

describe('speed budgets', () => {
  it('validate on the starter takes under 2 s', () => {
    const r = timed(['validate', starter, '--json']);
    expect(r.status, r.out).toBe(0);
    expect(r.ms).toBeLessThan(2000);
  });

  it('the starter and template scenario suites take under 60 s each', () => {
    for (const dir of [starter, template]) {
      const r = timed(['test', '--dir', dir, '--json']);
      expect(r.status, r.out).toBe(0);
      expect(r.ms).toBeLessThan(60_000);
    }
  }, 150_000);
});
