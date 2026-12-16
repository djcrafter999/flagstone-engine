import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROOT } from './site.ts';

/**
 * The README screenshots (`pnpm docs:screenshots`): the starter game in
 * three scenes, taken with `flagstone screenshot` so a release can take
 * them again. The starter's art is the generated placeholder art, so the
 * images are safe to publish. Needs `pnpm build` and a Chromium
 * (`PLAYWRIGHT_EXECUTABLE_PATH`, or `pnpm --filter @flagstone-engine/e2e install-browsers`).
 */

/** One screenshot: the output name and the `flagstone screenshot` options that set it up. */
interface Shot {
  readonly name: string;
  readonly args: readonly string[];
}

export const SHOTS: readonly Shot[] = [
  { name: 'town-day', args: ['--at', '16,14', '--time', '10:00', '--weather', 'clear'] },
  { name: 'town-night-rain', args: ['--at', '16,17', '--time', '22:00', '--weather', 'starter:rain'] },
  { name: 'cave', args: ['--at', '8,7,0,starter:cave', '--wait-ms', '3000'] },
];

/** Clips taken with `flagstone capture`: the script, and the GIFs of it that go into docs/images. */
export const CAPTURES: readonly { readonly script: string; readonly gifs: readonly string[] }[] = [
  { script: 'examples/starter/captures/rat-fight.ts', gifs: ['rat-fight'] },
];

export const OUT_DIR = join(ROOT, 'docs/images');

/** `node tools/docs-site/src/screenshots.ts`: writes docs/images/<name>.png and <clip>.gif. */
if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]) {
  mkdirSync(OUT_DIR, { recursive: true });
  for (const shot of SHOTS) {
    const out = join(OUT_DIR, `${shot.name}.png`);
    execFileSync(
      process.execPath,
      [
        join(ROOT, 'packages/cli/dist/bin.js'),
        'screenshot',
        join(ROOT, 'examples/starter'),
        '--out',
        out,
        ...shot.args,
      ],
      { stdio: 'inherit' },
    );
  }
  for (const clip of CAPTURES) {
    const out = mkdtempSync(join(tmpdir(), 'flagstone-capture-'));
    execFileSync(
      process.execPath,
      [
        join(ROOT, 'packages/cli/dist/bin.js'),
        'capture',
        join(ROOT, clip.script),
        join(ROOT, 'examples/starter'),
        '--out',
        out,
      ],
      { stdio: 'inherit' },
    );
    for (const gif of clip.gifs) copyFileSync(join(out, `${gif}.gif`), join(OUT_DIR, `${gif}.gif`));
  }
}
