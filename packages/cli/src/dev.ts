import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { formatProblem, type Project } from '@flagstone-engine/schema';
import {
  attachConsole,
  CONFIG_FILE,
  folderWriter,
  GameServer,
  openProject,
  type PlayHereResult,
  type RunningHost,
  SqliteStorage,
  StorageError,
  startHost,
} from '@flagstone-engine/server';
import { resolveModules } from '@flagstone-engine/sim';
import { buildGameBundle } from './client-bundle.ts';
import { type Io, reportFailure } from './output.ts';
import { newAdminToken, writeAdminFile } from './server-tools.ts';
import { reloadText, watchGame } from './watch.ts';

/** What `flagstone dev` runs with. */
export interface DevOptions {
  readonly dir: string;
  readonly port: number;
  readonly host: string;
  readonly seed: number;
  readonly json: boolean;
  /** Database file; default `<dir>/data/<game id>.db`. `:memory:` keeps nothing. */
  readonly db?: string;
  /** Overrides `server.lingerMs`. */
  readonly lingerMs?: number;
  /** Simulated network latency in ms (round trip), for trying the game as a distant player. */
  readonly lagMs?: number;
  /** Terminal input whose lines run as admin commands (the server console). */
  readonly console?: NodeJS.ReadableStream;
  /** Called when the server stops itself (the `shutdown` command). */
  readonly onExit?: (code: number) => void;
  /** Built browser client; defaults to this package's dist-web, or a per-game build when the game has modules. */
  readonly clientDir?: string;
  /** Rebuild the per-game browser client even if the cached one matches. */
  readonly rebuildClient?: boolean;
  /** Hot reload: watch content/, scripts/ and the config (default true). */
  readonly watch?: boolean;
  /** Built editor app; defaults to this package's dist-editor. Without one, `/editor` answers 404. */
  readonly editorDir?: string;
  /** The admin endpoint's token; default a new random one. */
  readonly adminToken?: string;
  /** Write `<dir>/data/admin.json` so `flagstone admin` finds this server (default true). */
  readonly adminFile?: boolean;
}

/** The client bundle that `pnpm build` writes. */
export const DEFAULT_CLIENT_DIR = fileURLToPath(new URL('../dist-web/', import.meta.url));

/** The character "Play here" in the editor plays as. */
export const PLAY_HERE_NAME = 'tester';

/** The editor app that `pnpm build` writes. */
export const DEFAULT_EDITOR_DIR = fileURLToPath(new URL('../dist-editor/', import.meta.url));

/**
 * `flagstone dev`: validates the game, serves it with the browser client
 * and runs the world. Resolves with the running host, or with an exit code
 * if it could not start.
 */
export async function dev(options: DevOptions, io: Io): Promise<RunningHost | number> {
  let clientDir = options.clientDir ?? DEFAULT_CLIENT_DIR;
  if (!existsSync(`${clientDir}/index.html`)) {
    return reportFailure(io, options.json, {
      code: 'TWC002',
      message: `The browser client is not built (no index.html in ${clientDir}).`,
      fix: 'Run `pnpm build` in the Flagstone repository.',
    });
  }
  const opened = await openProject(options.dir);
  const errors = opened.problems.filter((p) => p.severity === 'error');
  if (opened.project === null || errors.length > 0) {
    if (options.json) io.out(`${JSON.stringify({ ok: false, problems: errors })}\n`);
    else io.err(`${errors.map(formatProblem).join('\n')}\n${errors.length} error(s); the game did not start.\n`);
    return 1;
  }
  const modules = resolveModules(opened.project.config.modules, 'flagstone:server-module', CONFIG_FILE).modules;
  if (options.clientDir === undefined && modules.length > 0) {
    try {
      clientDir = (
        await buildGameBundle({
          dir: opened.dir,
          baseClientDir: DEFAULT_CLIENT_DIR,
          modules: modules.map((m) => ({ id: m.def.id, version: m.def.version })),
          force: options.rebuildClient === true,
          log: options.json ? () => {} : (line) => io.err(`${line}\n`),
        })
      ).dir;
    } catch (error) {
      return reportFailure(io, options.json, {
        code: 'TWC007',
        message: `Building the browser client failed: ${error instanceof Error ? error.message : String(error)}`,
        fix: "Check that every module in flagstone.config.ts has a client entry (the 'browser' export condition) that builds.",
      });
    }
  }
  const withLinger = (p: Project): Project =>
    options.lingerMs === undefined
      ? p
      : { ...p, config: { ...p.config, server: { ...p.config.server, lingerMs: options.lingerMs } } };
  const project = withLinger(opened.project);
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
  const log = options.json ? () => {} : (line: string) => io.err(`${line}\n`);
  // Live edits are written back to the game folder; the watcher tells them from other changes.
  const writer = folderWriter(opened.dir);
  let rebuildSoon: () => void = () => {};
  let host: RunningHost | undefined;
  const serverFor = (p: Project, scripts: typeof opened.scripts): GameServer =>
    new GameServer({
      project: p,
      seed: options.seed,
      storage,
      log,
      scripts,
      writer,
      onContentChanged: () => host?.contentChanged?.(),
      onRestartNeeded: () => rebuildSoon(),
    });
  let server = serverFor(project, opened.scripts);
  const adminToken = options.adminToken ?? newAdminToken();
  const editorDir = options.editorDir ?? DEFAULT_EDITOR_DIR;
  /**
   * "Play here" (06-editor.md): the page opens the game as the dev test
   * character, which is teleported to the tile once it is in the world.
   */
  let playTimer: ReturnType<typeof setInterval> | undefined;
  const playHere = async (at: { map: string; x: number; y: number; floor: number }): Promise<PlayHereResult> => {
    if (!server.project.maps.has(at.map)) return { ok: false, message: `No map ${at.map} in the running world.` };
    if (playTimer !== undefined) clearInterval(playTimer);
    const started = Date.now();
    const line = ['teleport', PLAY_HERE_NAME, at.x, at.y, at.floor, at.map].join(' ');
    playTimer = setInterval(() => {
      const online = server.players().some((p) => p.name === PLAY_HERE_NAME && p.online);
      // Give a new tab a moment to take the character over, then move it.
      if (online && Date.now() - started > 500) {
        clearInterval(playTimer);
        playTimer = undefined;
        server.runCommand(line, { accountId: null, name: 'editor', role: 'admin' });
      } else if (Date.now() - started > 60_000) {
        clearInterval(playTimer);
        playTimer = undefined;
      }
    }, 200);
    return { ok: true, url: `/?name=${PLAY_HERE_NAME}` };
  };
  try {
    host = await startHost({
      server,
      adminToken,
      gameDir: opened.dir,
      clientDir,
      port: options.port,
      host: options.host,
      liveReload: options.watch !== false,
      ...(options.lagMs === undefined ? {} : { lagMs: options.lagMs }),
      editor: {
        devToken: newAdminToken(),
        playHere: (at) => playHere(at),
        ...(existsSync(join(editorDir, 'index.html')) ? { appDir: editorDir } : {}),
      },
    });
  } catch (error) {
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
  const started: RunningHost = host;
  /** Changes the hot reload cannot swap in (map size, floors, layers, new maps): a new world. */
  const rebuild = async (): Promise<string | null> => {
    const next = await openProject(opened.dir);
    if (next.project === null || next.problems.some((p) => p.severity === 'error'))
      return 'The game has errors; the world was not rebuilt.';
    server = serverFor(withLinger(next.project), next.scripts);
    wire();
    started.replaceServer(server);
    return null;
  };
  // A live edit of a map's shape: the files are written, so rebuild from them.
  let rebuilding: Promise<unknown> = Promise.resolve();
  rebuildSoon = () => {
    rebuilding = rebuilding.then(async () => {
      const failed = await rebuild();
      if (failed !== null) log(failed);
    });
  };
  const removeAdminFile =
    options.adminFile === false ? () => undefined : writeAdminFile(opened.dir, started.url, adminToken);
  let detachConsole = (): void => {};
  /** Connects the current server to the console and the `shutdown` command. */
  const wire = (): void => {
    server.onShutdown = () => {
      void host?.close().then(() => options.onExit?.(0));
    };
    detachConsole();
    // Lines typed into the terminal run as admin commands (actor `console`).
    if (options.console) detachConsole = attachConsole(server, options.console, (t) => io.out(t));
  };
  const stopWatching =
    options.watch === false
      ? () => {}
      : watchGame(opened.dir, {
          server: () => server,
          host: started,
          report: (r) => {
            if (options.json) io.out(`${JSON.stringify({ event: 'reload', ...r })}\n`);
            else io.err(reloadText(r));
          },
          afterReload: (files) => server.filesChanged(files).external,
          rebuild,
        });
  let closing: Promise<void> | undefined;
  host = {
    url: started.url,
    port: started.port,
    ...(started.contentChanged === undefined ? {} : { contentChanged: () => started.contentChanged?.() }),
    replaceServer: (next) => started.replaceServer(next),
    close() {
      closing ??= (async () => {
        stopWatching();
        detachConsole();
        removeAdminFile();
        if (playTimer !== undefined) clearInterval(playTimer);
        await started.close();
        storage.close();
      })();
      return closing;
    },
  };
  wire();
  if (options.json)
    io.out(
      `${JSON.stringify({ ok: true, game: project.config.id, url: host.url, editor: `${host.url}/editor/`, port: host.port, db: dbPath })}\n`,
    );
  else
    io.out(
      `${project.config.name} is running at ${host.url}\nOpen it in two browser tabs (add ?name=alice to pick a name); the editor is at ${host.url}/editor/. Saves go to ${dbPath}. Type admin commands here (help lists them). Ctrl+C stops it.\n`,
    );
  return host;
}
