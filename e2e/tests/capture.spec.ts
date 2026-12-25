import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from '@playwright/test';

/**
 * #72: the starter's README clip as a test of real play. `flagstone capture`
 * starts its own server of the starter, the browser player and a bot kill a
 * rat and the player picks up its loot; every step of the script is a check.
 */
const root = join(import.meta.dirname, '../..');

test('a capture script plays the starter and writes a GIF (#72)', async () => {
  test.setTimeout(150_000);
  const out = mkdtempSync(join(tmpdir(), 'tw-capture-e2e-'));
  const args = [
    'packages/cli/dist/bin.js',
    'capture',
    'examples/starter/captures/rat-fight.ts',
    'examples/starter',
    '--out',
    out,
    '--timeout-ms',
    '120000',
    '--json',
    ...(process.env.PLAYWRIGHT_EXECUTABLE_PATH === undefined
      ? []
      : ['--browser', process.env.PLAYWRIGHT_EXECUTABLE_PATH]),
  ];
  const result = await promisify(execFile)('node', args, { cwd: root, encoding: 'utf8' }).catch(
    (error: { stdout?: string }) => ({ stdout: error.stdout ?? '' }),
  );
  const report = JSON.parse(result.stdout) as { ok: boolean; files?: string[]; pageErrors?: string[] };
  expect(report, result.stdout).toMatchObject({ ok: true, pageErrors: [] });
  const gif = join(out, 'rat-fight.gif');
  expect(existsSync(gif)).toBe(true);
  expect(readFileSync(gif).subarray(0, 6).toString()).toBe('GIF89a');
  expect(existsSync(join(out, 'rat-fight-bag.png'))).toBe(true);
});
