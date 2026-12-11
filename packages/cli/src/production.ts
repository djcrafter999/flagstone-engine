import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { formatProblem } from '@flagstone-engine/schema';
import {
  attachConsole,
  CONFIG_FILE,
  GameServer,
  openProject,
  type RunningHost,
  SqliteStorage,
  StorageError,
  startHost,
} from '@flagstone-engine/server';
import { resolveModules } from '@flagstone-engine/sim';
import { int, parse, str, UsageError } from './args.ts';
import { buildGameBundle } from './client-bundle.ts';
import { DEFAULT_CLIENT_DIR, DEFAULT_EDITOR_DIR } from './dev.ts';
import { type Io, reportFailure } from './output.ts';
import { newAdminToken, writeAdminFile } from './server-tools.ts';

export const BUILD_USAGE = `Usage: flagstone build [dir] [--out <dir>] [--json]

Builds the game's browser client for \`flagstone start\` (decision 0050):
the app with the game's client modules, into <dir>/dist/client (or --out).
Run it after every change to the config, modules or engine version; content
and maps are served from the game folder and need no build.`;

export const START_USAGE = `Usage: flagstone start [dir] [options]

Runs the game as a production server (decision 0050): no file watching, no
\`?name=\` logins, no editor shortcuts. Build the client first with
\`flagstone build\`. Stops cleanly on SIGTERM or Ctrl+C (saves first).

Options:
  --port <n>       HTTP and WebSocket port (default: $PORT, else 3000)
  --host <h>       Interface to listen on (default 127.0.0.1; 0.0.0.0 in a container)
  --db <path>      Database file (default <dir>/data/<game id>.db)
  --client <dir>   Built client (default <dir>/dist/client)
  --seed <n>       World RNG seed (default 1)
  --trust-proxy    Behind a reverse proxy on this machine: take client
                   addresses from X-Forwarded-For (per-IP limits, bans)
  --json           Log one JSON object per line`;

/** Where `flagstone build` puts the client by default. */
export function defaultBuildDir(gameDir: string): string {
  return join(resolve(gameDir), 'dist', 'client');
}

/** `flagstone build`: the browser client for a production server. */
export async function buildCommand(args: readonly string[], io: Io): Promise<number> {
  const p = parse(args, { out: { type: 'string' } }, BUILD_USAGE);
  const json = p.values['json'] === true;
  const dir = p.positionals[0] ?? '.';
  const opened = await openProject(dir);
  const errors = opened.problems.filter((x) => x.severity === 'error');
  if (opened.project === null || errors.length > 0) {
    if (json) io.out(`${JSON.stringify({ ok: false, problems: errors })}\n`);
    else io.err(`${errors.map(formatProblem).join('\n')}\n${errors.length} error(s); nothing was built.\n`);
    return 1;
  }
  if (!existsSync(join(DEFAULT_CLIENT_DIR, 'index.html'))) {
    return reportFailure(io, json, {
      code: 'TWC002',
      message: `The browser client is not built (no index.html in ${DEFAULT_CLIENT_DIR}).`,
      fix: 'Run `pnpm build` in the Flagstone repository, or reinstall @flagstone-engine/cli.',
    });
  }
  const out = resolve(str(p.values['out']) ?? defaultBuildDir(opened.dir));
  const modules = resolveModules(opened.project.config.modules, 'flagstone:server-module', CONFIG_FILE).modules;
  try {
    if (modules.length > 0) {
      await buildGameBundle({
        dir: opened.dir,
        baseClientDir: DEFAULT_CLIENT_DIR,
        modules: modules.map((m) => ({ id: m.def.id, version: m.def.version })),
        force: true,
        outDir: out,
        log: json ? () => {} : (line) => io.err(`${line}\n`),
      });
    } else {
      rmSync(out, { recursive: true, force: true });
      mkdirSync(out, { recursive: true });
      cpSync(DEFAULT_CLIENT_DIR, out, { recursive: true });
    }
  } catch (error) {
    return reportFailure(io, json, {
      code: 'TWC007',
      message: `Building the browser client failed: ${error instanceof Error ? error.message : String(error)}`,
      fix: "Check that every module in flagstone.config.ts has a client entry (the 'browser' export condition) that builds.",
    });
  }
  if (json) io.out(`${JSON.stringify({ ok: true, game: opened.project.config.id, out })}\n`);
  else io.out(`Built the browser client of ${opened.project.config.name} into ${out}.\n`);
  return 0;
}

export interface StartOptions {
  readonly dir: string;
  readonly port: number;
  readonly host: string;
  readonly seed: number;
  readonly json: boolean;
  readonly db?: string;
  readonly clientDir?: string;
  readonly trustProxy: boolean;
  /** Terminal input whose lines run as admin commands. */
  readonly console?: NodeJS.ReadableStream;
  /** Called when the server stops itself (the `shutdown` command). */
  readonly onExit?: (code: number) => void;
}

/** Parses `flagstone start` arguments; throws UsageError. */
export function startOptions(args: readonly string[], env: Readonly<Record<string, string | undefined>>): StartOptions {
  const p = parse(
    args,
    {
      port: { type: 'string' },
      host: { type: 'string' },
      db: { type: 'string' },
      client: { type: 'string' },
      seed: { type: 'string' },
      'trust-proxy': { type: 'boolean' },
    },
    START_USAGE,
  );
  const port = int('--port', str(p.values['port']) ?? env['PORT'], START_USAGE, 3000);
  if (port < 0 || port > 65535) throw new UsageError('--port must be a number from 0 to 65535.', START_USAGE);
  const db = str(p.values['db']);
  const clientDir = str(p.values['client']);
  return {
    dir: p.positionals[0] ?? '.',
    port,
    host: str(p.values['host']) ?? '127.0.0.1',
    seed: int('--seed', p.values['seed'], START_USAGE, 1),
    json: p.values['json'] === true,
    trustProxy: p.values['trust-proxy'] === true,
    ...(db === undefined ? {} : { db }),
    ...(clientDir === undefined ? {} : { clientDir }),
  };
}

/** One log line: text, or with --json an object with the time and the message. */
function logger(io: Io, json: boolean): (line: string) => void {
  return json
    ? (line) => io.out(`${JSON.stringify({ time: new Date().toISOString(), level: 'info', msg: line })}\n`)
    : (line) => io.err(`${line}\n`);
}

/**
 * `flagstone start`: serves a built game without the development
 * conveniences of `dev`. Resolves with the running host, or an exit code.
 */
export async function start(options: StartOptions, io: Io): Promise<RunningHost | number> {
  const opened = await openProject(options.dir);
  const errors = opened.problems.filter((p) => p.severity === 'error');
  if (opened.project === null || errors.length > 0) {
    if (options.json) io.out(`${JSON.stringify({ ok: false, problems: errors })}\n`);
    else io.err(`${errors.map(formatProblem).join('\n')}\n${errors.length} error(s); the game did not start.\n`);
    return 1;
  }
  const project = opened.project;
  const clientDir = resolve(options.clientDir ?? defaultBuildDir(opened.dir));
  if (!existsSync(join(clientDir, 'index.html'))) {
    return reportFailure(io, options.json, {
      code: 'TWC042',
      message: `The game's browser client is not built (no index.html in ${clientDir}).`,
      fix: `Run \`flagstone build ${options.dir}\` first, or pass the built client with --client.`,
    });
  }
  const dbPath = options.db ?? join(opened.dir, 'data', `${project.config.id}.db`);
  let storage: SqliteStorage;
  try {
    storage = new SqliteStorage({ path: dbPath });
  } catch (error) {
    if (!(error instanceof StorageError)) throw error;
    return reportFailure(io, options.json, {
      code: error.code,
      message: error.message.split('\n')[0] ?? '',
      fix: error.fix,
    });
  }
  const log = logger(io, options.json);
  const server = new GameServer({ project, seed: options.seed, storage, log, scripts: opened.scripts });
  const adminToken = newAdminToken();
  let started: RunningHost;
  try {
    started = await startHost({
      server,
      adminToken,
      gameDir: opened.dir,
      clientDir,
      port: options.port,
      host: options.host,
      log,
      mode: 'production',
      trustProxy: options.trustProxy,
      // The live editor for moderator and admin accounts; no password-free shortcuts.
      editor: existsSync(join(DEFAULT_EDITOR_DIR, 'index.html')) ? { appDir: DEFAULT_EDITOR_DIR } : {},
    });
  } catch (error) {
    server.close('shutdown');
    storage.close();
    const busy = error instanceof Error && 'code' in error && error.code === 'EADDRINUSE';
    return reportFailure(io, options.json, {
      code: busy ? 'TWC003' : 'TWC004',
      message: busy
        ? `Port ${options.port} is already in use.`
        : `The server failed to start: ${error instanceof Error ? error.message : String(error)}`,
      fix: busy
        ? 'Pass another port with --port, or stop the other server.'
        : 'Fix what the message says; `flagstone validate` checks the game.',
    });
  }
  const removeAdminFile = writeAdminFile(opened.dir, started.url, adminToken);
  const detachConsole = options.console ? attachConsole(server, options.console, (t) => io.out(t)) : () => {};
  let closing: Promise<void> | undefined;
  const host: RunningHost = {
    url: started.url,
    port: started.port,
    replaceServer: (next) => started.replaceServer(next),
    close() {
      closing ??= (async () => {
        log('Stopping: saving the world and closing connections.');
        detachConsole();
        removeAdminFile();
        await started.close();
        storage.close();
        log('Stopped.');
      })();
      return closing;
    },
  };
  server.onShutdown = () => {
    void host.close().then(() => options.onExit?.(0));
  };
  if (options.json)
    io.out(
      `${JSON.stringify({ time: new Date().toISOString(), level: 'info', msg: 'started', game: project.config.id, url: host.url, port: host.port, db: dbPath })}\n`,
    );
  else io.out(`${project.config.name} is serving on ${options.host}:${host.port}. Saves go to ${dbPath}.\n`);
  return host;
}
