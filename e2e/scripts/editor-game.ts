/**
 * Web server for the editor's browser tests (e2e/tests/editor.spec.ts):
 * copies examples/starter to e2e/.tmp/editor-game, because the editor
 * writes the game's files, and runs `flagstone dev` on the copy.
 *
 *   node e2e/scripts/editor-game.ts <port> [folder] [dev options...]
 *
 * `folder` (default `editor-game`) names the copy under e2e/.tmp, so other
 * tests can run their own copy with other options (the lag test).
 * `--without-chat` leaves the chat module out of the copy's config, and
 * `--without-rats` leaves the rats out of the town. `--bind-space` adds a
 * module that binds Space and counts its presses in `<body data-space>`.
 */
import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const source = join(root, 'examples/starter');
const port = process.argv[2] ?? '5198';
const target = join(root, 'e2e/.tmp', process.argv[3] ?? 'editor-game');
const withoutChat = process.argv.includes('--without-chat');
const withoutRats = process.argv.includes('--without-rats');
const bindSpace = process.argv.includes('--bind-space');
const own = ['--without-chat', '--without-rats', '--bind-space'];
const extra = process.argv.slice(4).filter((a) => !own.includes(a));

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
if (withoutChat) {
  const file = join(target, 'flagstone.config.ts');
  const config = readFileSync(file, 'utf8');
  const changed = config.replace('...kitRpg({', '...kitRpg({\n      chat: false,');
  if (changed === config) throw new Error(`No kitRpg({ in ${file} to take chat out of.`);
  writeFileSync(file, changed);
}
if (withoutRats) {
  const file = join(target, 'content/maps/town/entities.json');
  const placed = JSON.parse(readFileSync(file, 'utf8')) as { props?: { npc?: string } }[];
  const kept = placed.filter((e) => e.props?.npc !== 'starter:rat');
  if (kept.length === placed.length) throw new Error(`No starter:rat in ${file} to take out.`);
  writeFileSync(file, JSON.stringify(kept, null, 2));
}
if (bindSpace) {
  // The starter does not depend on these packages itself, so the module names their files.
  const dir = join(target, 'modules/spacer');
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, 'shared.ts'),
    `import { defineModule } from '../../../../../packages/sim/dist/index.js';
export const spacerModule = defineModule({ id: 'spacer', version: '1.0.0' });
`,
  );
  writeFileSync(
    join(dir, 'server.ts'),
    `import { defineServer } from '../../../../../packages/server/dist/index.js';
import { spacerModule } from './shared.ts';
export const spacer = defineServer(spacerModule, () => ({}));
`,
  );
  writeFileSync(
    join(dir, 'client.ts'),
    `import { defineClient } from '../../../../../packages/client/dist/index.js';
import { spacerModule } from './shared.ts';
export const spacer = defineClient(spacerModule, (ctx) => {
  let presses = 0;
  ctx.bind('Space', 'Count', () => {
    document.body.dataset.space = String(++presses);
  });
  return {};
});
`,
  );
  const packageFile = join(target, 'package.json');
  const pkg = JSON.parse(readFileSync(packageFile, 'utf8')) as Record<string, unknown>;
  pkg.imports = { '#spacer': { browser: './modules/spacer/client.ts', default: './modules/spacer/server.ts' } };
  writeFileSync(packageFile, JSON.stringify(pkg, null, 2));
  const file = join(target, 'flagstone.config.ts');
  const config = readFileSync(file, 'utf8');
  const changed = config.replace('modules: [', 'modules: [\n    [spacer, {}],');
  if (changed === config) throw new Error(`No modules: [ in ${file} to add the Space module to.`);
  writeFileSync(file, `import { spacer } from '#spacer';\n${changed}`);
}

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
