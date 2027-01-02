import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';

/**
 * `pnpm ci:local [--only <ids>] [--skip <ids>] [--list] [--json]`: the jobs
 * of `.github/workflows/ci.yml`, run on this machine.
 * Outside djcrafter999/flagstone-engine GitHub runs them only on a PR labelled
 * `release` and on a manual run, so this is how a change is checked day to day.
 *
 * Each job runs on the Node version CI uses: the one in `.nvmrc`, or the
 * floor. A version that is not the `node` on PATH is
 * downloaded once from nodejs.org, checked against its SHASUMS256.txt and
 * kept in ~/.cache/flagstone/node. Jobs run one after another in this
 * checkout and a failed job does not stop the rest, as with CI's
 * `fail-fast: false`. Exits 1 when any job fails.
 *
 * `deploy` needs Docker and free ports 80 and 443. macOS and Linux only.
 * With PLAYWRIGHT_CHANNEL or PLAYWRIGHT_EXECUTABLE_PATH set
 * (e2e/playwright.config.ts), `e2e` uses that browser and skips
 * `playwright install`: for sandboxes that cannot download Playwright's
 * Chromium. In a sandbox whose network proxy re-signs TLS, the `npm ci`
 * inside `deploy`'s Docker build fails on the certificate; run that job on
 * a normal machine (`--skip deploy` in the sandbox).
 */

const FLOOR = '24.11.0';

type Step = { readonly name: string; readonly cmd: string; readonly args: readonly string[]; readonly cwd?: string };
type Job = {
  readonly id: string;
  readonly name: string;
  readonly node: 'nvmrc' | 'floor';
  readonly steps: () => Step[];
};

const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
const nvmrc = readFileSync(join(root, '.nvmrc'), 'utf8').trim().replace(/^v/, '');
const pnpm = (...args: string[]): Step => ({ name: `pnpm ${args.join(' ')}`, cmd: 'pnpm', args });

const deployGame = join(tmpdir(), 'flagstone-ci-mygame');
const caddyCert = join(tmpdir(), 'flagstone-ci-caddy-root.crt');
const compose = (...args: string[]): Step => ({
  name: `docker compose ${args.join(' ')}`,
  cmd: 'docker',
  args: ['compose', '-f', join(deployGame, 'deploy/compose.yaml'), ...args],
});
const botCheck: Step = {
  name: 'a bot plays over wss://',
  cmd: 'env',
  args: [
    `NODE_EXTRA_CA_CERTS=${caddyCert}`,
    'node',
    'tools/release/src/bot-check.ts',
    'https://localhost',
    'deploycheck',
  ],
};

/** The jobs of ci.yml, in its order. Keep the two in step. */
const jobs: readonly Job[] = [
  {
    id: 'check',
    name: `pnpm check (Node .nvmrc)`,
    node: 'nvmrc',
    steps: () => [
      pnpm('install', '--frozen-lockfile'),
      pnpm('audit', '--prod', '--audit-level', 'moderate'),
      pnpm('audit', '--audit-level', 'high'),
      pnpm('check'),
      pnpm('docs:site'),
    ],
  },
  {
    id: 'check-floor',
    name: `pnpm check (Node ${FLOOR})`,
    node: 'floor',
    steps: () => [pnpm('install', '--frozen-lockfile'), pnpm('check')],
  },
  {
    id: 'e2e',
    name: 'Browser tests',
    node: 'nvmrc',
    steps: () => [
      pnpm('install', '--frozen-lockfile'),
      // e2e/playwright.config.ts: these use a browser that is already installed.
      ...(process.env['PLAYWRIGHT_CHANNEL'] === undefined && process.env['PLAYWRIGHT_EXECUTABLE_PATH'] === undefined
        ? [pnpm('--filter', '@flagstone-engine/e2e', 'exec', 'playwright', 'install', 'chromium')]
        : []),
      pnpm('build'),
      pnpm('test:e2e'),
    ],
  },
  {
    id: 'load',
    name: 'Load and soak tests',
    node: 'nvmrc',
    steps: () => [pnpm('install', '--frozen-lockfile'), pnpm('build'), pnpm('test:load')],
  },
  {
    id: 'fuzz',
    name: 'Fuzzing (10 minutes)',
    node: 'nvmrc',
    steps: () => [pnpm('install', '--frozen-lockfile'), pnpm('build'), pnpm('test:fuzz')],
  },
  {
    id: 'floor',
    name: `Install on Node ${FLOOR}`,
    node: 'floor',
    steps: () => [pnpm('install', '--frozen-lockfile'), pnpm('build'), pnpm('test:install')],
  },
  {
    id: 'deploy',
    name: 'Install and deployment guide (Docker, Caddy, TLS)',
    node: 'nvmrc',
    steps: () => {
      rmSync(deployGame, { recursive: true, force: true });
      return [
        { name: 'docker is running', cmd: 'docker', args: ['info', '--format', '{{.ServerVersion}}'] },
        pnpm('install', '--frozen-lockfile'),
        pnpm('build'),
        pnpm('test:install', '--keep', deployGame),
        {
          name: 'DOMAIN=localhost in deploy/.env',
          cmd: 'sh',
          args: ['-c', 'echo DOMAIN=localhost > "$0"', join(deployGame, 'deploy/.env')],
        },
        compose('up', '-d', '--build', '--wait', '--wait-timeout', '180'),
        {
          name: "copy Caddy's local root certificate",
          cmd: 'sh',
          args: [
            '-c',
            `for i in $(seq 1 30); do docker compose -f "$0" cp caddy:/data/caddy/pki/authorities/local/root.crt "$1" && exit 0; sleep 2; done; exit 1`,
            join(deployGame, 'deploy/compose.yaml'),
            caddyCert,
          ],
        },
        botCheck,
        compose(
          'exec',
          '-T',
          'game',
          'node',
          'node_modules/@flagstone-engine/cli/dist/bin.js',
          'db',
          'backup',
          '--json',
        ),
        compose('restart', 'game'),
        { name: 'wait 5 s', cmd: 'sleep', args: ['5'] },
        botCheck,
        compose('kill', 'caddy'),
        compose('start', 'caddy'),
        { name: 'wait 5 s', cmd: 'sleep', args: ['5'] },
        botCheck,
      ];
    },
  },
];

const args = process.argv.slice(2);
const json = args.includes('--json');
const listOf = (flag: string): string[] | undefined => {
  const at = args.indexOf(flag);
  return at < 0 ? undefined : (args[at + 1] ?? '').split(',').filter((id) => id !== '');
};
const only = listOf('--only');
const skip = listOf('--skip') ?? [];
const out = (text: string): void => {
  (json ? process.stderr : process.stdout).write(text);
};

if (args.includes('--list')) {
  if (json) process.stdout.write(`${JSON.stringify({ ok: true, jobs: jobs.map(({ id, name }) => ({ id, name })) })}\n`);
  else for (const job of jobs) process.stdout.write(`${job.id.padEnd(12)} ${job.name}\n`);
  process.exit(0);
}
const unknown = [...(only ?? []), ...skip].filter((id) => !jobs.some((job) => job.id === id));
if (unknown.length > 0) {
  const message = `CI_LOCAL_UNKNOWN_JOB: no job ${unknown.join(', ')}. Jobs: ${jobs.map((job) => job.id).join(', ')} (see --list).`;
  if (json) process.stdout.write(`${JSON.stringify({ ok: false, error: message })}\n`);
  else process.stderr.write(`${message}\n`);
  process.exit(2);
}
if (process.platform !== 'darwin' && process.platform !== 'linux') {
  process.stderr.write('CI_LOCAL_PLATFORM: pnpm ci:local runs on macOS and Linux. Use WSL on Windows.\n');
  process.exit(2);
}

/** The bin folder of Node `version`: the `node` on PATH if it is that version, else a checked download. */
const nodeBin = (version: string): string | undefined => {
  if (process.version === `v${version}`) return undefined;
  const platform = process.platform === 'darwin' ? 'darwin' : 'linux';
  const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
  const name = `node-v${version}-${platform}-${arch}`;
  const cache = join(process.env['XDG_CACHE_HOME'] ?? join(homedir(), '.cache'), 'flagstone', 'node');
  const bin = join(cache, name, 'bin');
  if (existsSync(join(bin, 'node'))) return bin;
  out(`\n== downloading Node ${version} into ${cache}\n`);
  mkdirSync(cache, { recursive: true });
  const base = `https://nodejs.org/dist/v${version}`;
  const tarball = join(cache, `${name}.tar.gz`);
  execFileSync('curl', ['-fsSL', '-o', tarball, `${base}/${name}.tar.gz`], { stdio: 'inherit' });
  const sums = execFileSync('curl', ['-fsSL', `${base}/SHASUMS256.txt`], { encoding: 'utf8' });
  const expected = sums
    .split('\n')
    .find((line) => line.endsWith(`  ${name}.tar.gz`))
    ?.split(' ')[0];
  const actual = createHash('sha256').update(readFileSync(tarball)).digest('hex');
  if (expected === undefined || expected !== actual) {
    rmSync(tarball, { force: true });
    throw new Error(`CI_LOCAL_NODE_CHECKSUM: ${name}.tar.gz does not match ${base}/SHASUMS256.txt; run again`);
  }
  const unpack = mkdtempSync(join(cache, 'unpack-'));
  execFileSync('tar', ['xzf', tarball, '-C', unpack]);
  renameSync(join(unpack, name), join(cache, name));
  rmSync(unpack, { recursive: true, force: true });
  rmSync(tarball, { force: true });
  return bin;
};

type Result = { id: string; name: string; node: string; ok: boolean; ms: number; failedStep?: string };
const results: Result[] = [];
const selected = jobs.filter((job) => (only === undefined || only.includes(job.id)) && !skip.includes(job.id));
for (const job of selected) {
  const version = job.node === 'nvmrc' ? nvmrc : FLOOR;
  const started = Date.now();
  const result: Result = { id: job.id, name: job.name, node: version, ok: true, ms: 0 };
  out(`\n==== ${job.name} on Node ${version}\n`);
  try {
    const bin = nodeBin(version);
    const env = {
      ...process.env,
      CI: 'true',
      PATH: bin === undefined ? process.env['PATH'] : `${bin}${delimiter}${process.env['PATH']}`,
    };
    const seen = execFileSync('pnpm', ['exec', 'node', '-p', 'process.version'], {
      cwd: root,
      env,
      encoding: 'utf8',
    }).trim();
    if (seen !== `v${version}`)
      throw new Error(
        `CI_LOCAL_NODE_VERSION: pnpm runs Node ${seen}, not v${version}; install pnpm as a Node script (corepack or npm), not as a standalone binary`,
      );
    for (const step of job.steps()) {
      out(`\n== ${step.name}\n`);
      const run = spawnSync(step.cmd, step.args, {
        cwd: step.cwd ?? root,
        env,
        stdio: ['ignore', json ? process.stderr : 'inherit', 'inherit'],
      });
      if (run.status !== 0) {
        result.ok = false;
        result.failedStep = step.name;
        break;
      }
    }
  } catch (e) {
    result.ok = false;
    result.failedStep = e instanceof Error ? e.message : String(e);
  }
  if (job.id === 'deploy') {
    if (existsSync(join(deployGame, 'deploy/compose.yaml'))) {
      if (!result.ok)
        spawnSync('docker', ['compose', '-f', join(deployGame, 'deploy/compose.yaml'), 'logs', '--no-color'], {
          stdio: ['ignore', json ? process.stderr : 'inherit', 'inherit'],
        });
      spawnSync('docker', ['compose', '-f', join(deployGame, 'deploy/compose.yaml'), 'down', '-v'], {
        stdio: 'ignore',
      });
    }
  }
  result.ms = Date.now() - started;
  results.push(result);
}

const ok = results.every((result) => result.ok);
const commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
const dirty = execFileSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' }).trim() !== '';
const summary = { ok, commit, dirty, jobs: results };
if (json) process.stdout.write(`${JSON.stringify(summary)}\n`);
else {
  process.stdout.write(`\n==== pnpm ci:local on ${commit}${dirty ? ' (uncommitted changes)' : ''}\n`);
  for (const r of results)
    process.stdout.write(
      `${r.ok ? 'pass' : 'FAIL'}  ${r.name} (Node ${r.node}, ${Math.round(r.ms / 1000)} s)${r.failedStep === undefined ? '' : `: ${r.failedStep}`}\n`,
    );
}
process.exit(ok ? 0 : 1);
