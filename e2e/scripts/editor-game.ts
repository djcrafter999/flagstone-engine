/**
 * Web server for the editor's browser tests (e2e/tests/editor.spec.ts):
 * copies examples/starter to e2e/.tmp/editor-game, because the editor
 * writes the game's files, and runs `flagstone dev` on the copy.
 *
 *   node e2e/scripts/editor-game.ts <port> [folder] [dev options...]
 *
 * `folder` (default `editor-game`) names the copy under e2e/.tmp, so other
 * tests can run their own copy with other options (the lag test).
 */
import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const source = join(root, 'examples/starter');
const port = process.argv[2] ?? '5198';
const target = join(root, 'e2e/.tmp', process.argv[3] ?? 'editor-game');
const extra = process.argv.slice(4);

rmSync(target, { recursive: true, force: true });
mkdirSync(target, { recursive: true });
cpSync(source, target, {
  recursive: true,
  filter: (from) => {
    const rel = from.slice(source.length);
    return !rel.startsWith('/node_modules') && !rel.startsWith('/data');
  },
});
// The game imports the engine and its modules through the starter's links.
if (existsSync(join(source, 'node_modules')))
  symlinkSync(realpathSync(join(source, 'node_modules')), join(target, 'node_modules'), 'dir');

const child = spawn(
  process.execPath,
  [
    join(root, 'packages/cli/dist/bin.js'),
    'dev',
    target,
    '--port',
    port,
    '--db',
    ':memory:',
    '--linger-ms',
    '1000',
    ...extra,
  ],
  { stdio: 'inherit' },
);
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => child.kill(signal));
child.on('exit', (code) => process.exit(code ?? 0));
