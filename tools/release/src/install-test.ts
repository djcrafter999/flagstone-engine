import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { connectBot } from '@flagstone-engine/bots';
import { packAll } from './packages.ts';

/**
 * `node tools/release/src/install-test.ts [--keep <dir>]`: the deployment
 * guide's first steps on the packed packages, in an empty folder
 * (decision 0054). Packs every package, installs the CLI from the
 * tarballs, runs `flagstone new`, installs the game, then `validate`,
 * `test`, `build` and `start`, and plays one bot over the real socket.
 * The only change from the guide: packages come from the tarballs, not
 * the registry. With --keep the game folder stays at <dir>, with the
 * tarballs in <dir>/vendor so that a Docker build there finds them (the
 * deployment CI job builds the guide's image from it).
 */

const keepAt = process.argv.indexOf('--keep');
const keep = keepAt < 0 ? undefined : process.argv[keepAt + 1];
const work = mkdtempSync(join(tmpdir(), 'tw-install-'));
const step = (text: string): void => {
  process.stdout.write(`\n== ${text}\n`);
};

step(`packing into ${work}/packs`);
const tarballs = packAll(join(work, 'packs'));
const fileSpec = (name: string): string => {
  const file = tarballs.get(name);
  if (file === undefined) throw new Error(`no tarball for ${name}`);
  return `file:${file}`;
};

/**
 * Runs one step. A step that outlives its timeout fails with its name and
 * the time it got (#71: a `flagstone build` that never exited used up the
 * job's 10 minutes and showed only `spawnSync npx ETIMEDOUT`).
 */
const run = (cwd: string, cmd: string, args: readonly string[], timeoutMs = 180_000): string => {
  const line = `${cmd} ${args.join(' ')}`;
  process.stdout.write(`$ ${line}\n`);
  const started = Date.now();
  try {
    return execFileSync(cmd, args, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'inherit'],
      timeout: timeoutMs,
      killSignal: 'SIGKILL',
    });
  } catch (error) {
    const code = error instanceof Error && 'code' in error ? error.code : undefined;
    if (code === 'ETIMEDOUT') {
      const stdout = error instanceof Error && 'stdout' in error ? String(error.stdout) : '';
      throw new Error(
        `\`${line}\` did not exit within ${timeoutMs / 1000} s (ran ${Math.round((Date.now() - started) / 1000)} s). Its output:\n${stdout}`,
      );
    }
    throw error;
  }
};

/** Points every engine dependency of the package.json in `dir` at the tarballs. */
const useTarballs = (dir: string, spec: (name: string) => string = fileSpec): void => {
  const file = join(dir, 'package.json');
  const pkg = JSON.parse(readFileSync(file, 'utf8')) as Record<string, Record<string, string> | unknown>;
  for (const field of ['dependencies', 'devDependencies']) {
    const deps = pkg[field];
    if (typeof deps !== 'object' || deps === null) continue;
    for (const name of Object.keys(deps)) if (tarballs.has(name)) Reflect.set(deps, name, spec(name));
  }
  pkg['overrides'] = Object.fromEntries([...tarballs.keys()].map((name) => [name, spec(name)]));
  writeFileSync(file, `${JSON.stringify(pkg, null, 2)}\n`);
};

step('install the CLI (guide: npx @flagstone-engine/cli new mygame)');
const tool = join(work, 'tool');
mkdirSync(tool);
writeFileSync(
  join(tool, 'package.json'),
  JSON.stringify({
    name: 'tool',
    private: true,
    dependencies: { '@flagstone-engine/cli': fileSpec('@flagstone-engine/cli') },
  }),
);
useTarballs(tool);
run(tool, 'npm', ['install', '--no-audit', '--no-fund'], 600_000);

step('flagstone new mygame');
const game = resolve(keep ?? join(work, 'mygame'));
const created = JSON.parse(run(tool, 'npx', ['flagstone', 'new', game, '--json'])) as { ok: boolean };
if (!created.ok) throw new Error('new failed');
// Dotfiles and folders must survive npm pack: the project kit (decision 0063).
for (const file of ['.github/workflows/ci.yml', '.claude/settings.json', '.nvmrc', 'art-source/README.md'])
  if (!existsSync(join(game, file))) throw new Error(`flagstone new from npm left out ${file}`);

step('npm install in the game');
if (keep === undefined) useTarballs(game);
else {
  mkdirSync(join(game, 'vendor'), { recursive: true });
  for (const file of tarballs.values()) copyFileSync(file, join(game, 'vendor', basename(file)));
  useTarballs(game, (name) => `file:vendor/${basename(fileSpec(name))}`);
}
run(game, 'npm', ['install', '--no-audit', '--no-fund'], 600_000);

step('validate, test, build');
const validated = JSON.parse(run(game, 'npx', ['flagstone', 'validate', '--json'])) as { ok: boolean };
if (!validated.ok) throw new Error('validate failed');
run(game, 'npx', ['flagstone', 'test']);
run(game, 'npx', ['flagstone', 'build']);

step('start, and a bot plays');
// The CLI's own binary, not npx: a signal to npx does not always reach the server it started.
const server: ChildProcess = spawn(
  process.execPath,
  [join(game, 'node_modules/@flagstone-engine/cli/dist/bin.js'), 'start', '--port', '0', '--json'],
  {
    cwd: game,
    stdio: ['ignore', 'pipe', 'inherit'],
  },
);
const url = await new Promise<string>((done, fail) => {
  let buffered = '';
  server.stdout?.on('data', (chunk: Buffer) => {
    buffered += chunk.toString();
    for (const line of buffered.split('\n')) {
      if (!line.startsWith('{')) continue;
      const entry = JSON.parse(line) as { msg?: string; url?: string };
      if (entry.msg === 'started' && entry.url !== undefined) done(entry.url);
    }
  });
  server.once('exit', (code) => fail(new Error(`start exited with ${code}`)));
  setTimeout(() => fail(new Error('start printed no "started" line within 60 s')), 60_000).unref();
});
try {
  const health = (await (await fetch(`${url}/health`)).json()) as { mode?: string };
  if (health.mode !== 'production') throw new Error(`health: ${JSON.stringify(health)}`);
  const page = await (await fetch(url)).text();
  if (!page.includes('<script')) throw new Error('the page has no client script');
  const bot = await connectBot(url, { name: 'installer' });
  const self = bot.self();
  const moved = await bot.step('east');
  process.stdout.write(`bot joined at ${self.x},${self.y}; step east: ${JSON.stringify(moved)}\n`);
  bot.close();
} finally {
  server.kill('SIGTERM');
}
await new Promise<void>((done) => {
  if (server.exitCode !== null) done();
  else server.once('exit', () => done());
});
step('ok');
process.exit(0);
