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
 * module that binds Space and counts its presses in `<body data-space>`; its
 * F8 opens the quest log and tries a HUD element, with the answers in
 * `<body data-opened>`.
 * `--hide-levels` sets the stats module's `showLevel` to false.
 * `--map-text={...}` sets the config's `mapText`, and `--pile` puts seven items
 * on the tile 12,7 of the town. `--paint-eve` draws the name of a player called
 * eve in magenta.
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
const hideLevels = process.argv.includes('--hide-levels');
const mapText = process.argv.find((a) => a.startsWith('--map-text='))?.slice('--map-text='.length);
const pile = process.argv.includes('--pile');
const paintEve = process.argv.includes('--paint-eve');
const own = [
  '--without-chat',
  '--without-rats',
  '--bind-space',
  '--hide-levels',
  '--map-text',
  '--pile',
  '--paint-eve',
];
const extra = process.argv.slice(4).filter((a) => !own.includes(a.split('=')[0] ?? a));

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
if (hideLevels) {
  const file = join(target, 'flagstone.config.ts');
  const config = readFileSync(file, 'utf8');
  const changed = config.replace('...kitRpg({', '...kitRpg({\n      stats: { showLevel: false },');
  if (changed === config) throw new Error(`No kitRpg({ in ${file} to hide levels in.`);
  writeFileSync(file, changed);
}
if (withoutRats) {
  const file = join(target, 'content/maps/town/entities.json');
  const placed = JSON.parse(readFileSync(file, 'utf8')) as { props?: { npc?: string } }[];
  const kept = placed.filter((e) => e.props?.npc !== 'starter:rat');
  if (kept.length === placed.length) throw new Error(`No starter:rat in ${file} to take out.`);
  writeFileSync(file, JSON.stringify(kept, null, 2));
}
/** Adds a module of the test's own to the copy. The starter doesn't depend on engine packages itself, so it names their files. */
function addModule(id: string, parts: { def?: string; server?: string; client?: string }): void {
  const dir = join(target, 'modules', id);
  mkdirSync(dir, { recursive: true });
  const dist = '../../../../../packages';
  writeFileSync(
    join(dir, 'shared.ts'),
    `import { defineModule } from '${dist}/sim/dist/index.js';
export const def = defineModule({ id: '${id}', version: '1.0.0', ${parts.def ?? ''} });
`,
  );
  writeFileSync(
    join(dir, 'server.ts'),
    `import { defineServer } from '${dist}/server/dist/index.js';
import { def } from './shared.ts';
export const ${id} = defineServer(def, (ctx) => {
${parts.server ?? ''}
  return {};
});
`,
  );
  writeFileSync(
    join(dir, 'client.ts'),
    `import { defineClient } from '${dist}/client/dist/index.js';
import { Name } from '${dist}/sim/dist/index.js';
import { def } from './shared.ts';
export const ${id} = defineClient(def, (ctx) => {
${parts.client ?? ''}
  return {};
});
`,
  );
  const packageFile = join(target, 'package.json');
  const pkg = JSON.parse(readFileSync(packageFile, 'utf8')) as { imports?: Record<string, unknown> };
  pkg.imports = {
    ...pkg.imports,
    [`#${id}`]: { browser: `./modules/${id}/client.ts`, default: `./modules/${id}/server.ts` },
  };
  writeFileSync(packageFile, JSON.stringify(pkg, null, 2));
  // Last in the list, after the modules it may use.
  editConfig(/\n {2}\],\n\}\);/, `\n    [${id}, {}],\n  ],\n});`);
  editConfig(/^/, `import { ${id} } from '#${id}';\n`);
}

function editConfig(find: RegExp, replacement: string): void {
  const file = join(target, 'flagstone.config.ts');
  const config = readFileSync(file, 'utf8');
  if (!find.test(config)) throw new Error(`No ${find.source} in ${file}.`);
  writeFileSync(
    file,
    config.replace(find, () => replacement),
  );
}

if (bindSpace)
  addModule('spacer', {
    client: `  let presses = 0;
  ctx.bind('Space', 'Count', () => {
    document.body.dataset.space = String(++presses);
  });
  ctx.bind('F8', 'Open', () => {
    document.body.dataset.opened = [ctx.openPanel('quests:log'), ctx.openPanel('stats:frame')].join();
  });`,
  });
if (mapText !== undefined) editConfig(/\n {2}modules: \[/, `\n  mapText: ${mapText},\n  modules: [`);
if (paintEve)
  addModule('painter', {
    client: `  ctx.decorate((e) => {
    const name = ctx.entity(e.id)?.get(Name)?.name;
    return name === 'eve' ? { labelColor: '#ff40ff' } : undefined;
  });`,
  });
if (pile)
  addModule('piler', {
    def: "dependsOn: ['inventory']",
    server: `  let done = false;
  ctx.onPlayerArrive((instance) => {
    if (done) return;
    done = true;
    for (let count = 1; count <= 7; count++)
      ctx.use('inventory').spawnGround(instance, { x: 12, y: 7, floor: 0 }, 'starter:plank', count);
  });`,
    client: `  ctx.decorate((e) =>
    e.position?.x === 12 && e.position.y === 7 ? { labelColor: '#ff40ff' } : undefined,
  );`,
  });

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
