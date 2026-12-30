import { parseArgs } from 'node:util';
import type { RunningHost } from '@flagstone-engine/server';
import { parse, UsageError } from './args.ts';
import { ART_USAGE, artCommand } from './art-command.ts';
import { CAPTURE_USAGE, captureCommand } from './capture.ts';
import { CONTENT_USAGE, contentCommand } from './content-command.ts';
import { dev } from './dev.ts';
import { DOCS_USAGE, docsCommand } from './docs-command.ts';
import { IMPORT_TILED_USAGE, importTiledCommand } from './import-tiled.ts';
import { MAP_USAGE, mapCommand } from './map.ts';
import { MODULE_USAGE, moduleCommand } from './module-command.ts';
import { NEW_USAGE, newCommand } from './new-command.ts';
import { type Io, reportFailure } from './output.ts';
import { BUILD_USAGE, buildCommand, START_USAGE, start, startOptions } from './production.ts';
import { SCHEMA_USAGE, schemaCommand } from './schema-command.ts';
import { SCREENSHOT_USAGE, screenshotCommand } from './screenshot.ts';
import { ADMIN_USAGE, adminCommand, DB_USAGE, dbCommand, INSPECT_USAGE, inspectCommand } from './server-tools.ts';
import { TEST_USAGE, testCommand } from './test-command.ts';
import { validate } from './validate.ts';

/** What `flagstone --help` prints. */
export const USAGE = `Usage: flagstone <command> [options]

Commands:
  new <folder> Create a game from the template (village, forest, a quest, tests).
  dev [dir]    Run a game with the browser client (default dir: .)
               --port <n>   HTTP and WebSocket port (default 3000; 0 picks one)
               --host <h>   Interface to listen on (default 127.0.0.1)
               --seed <n>   World RNG seed (default 1)
               --db <path>  Database file (default <dir>/data/<game id>.db;
                            :memory: keeps nothing)
               --linger-ms <n>  Override server.lingerMs: how long a dropped
                            player's character waits for a reconnect
               --lag-ms <n> Add this much round-trip latency to game
                            connections, to try the game as a distant player
               --rebuild-client  Rebuild the game's browser client (games
                            with modules get their own build, cached in data/client)
               --no-watch   No hot reload. By default changes to content/,
                            scripts/ and the config are re-validated and
                            swapped in live when safe (open pages reload);
                            others print "Restart required".
  build [dir]  Build the game's browser client for \`flagstone start\`
               (into <dir>/dist/client; --out <dir> elsewhere).
  start [dir]  Run the game as a production server: no file watching, no
               ?name= logins. \`flagstone start --help\` lists the options
               (--port, --host, --db, --trust-proxy, ...).
  validate [dir]
               Check a game folder: every problem with file, line, code and fix.
               Exits 1 on errors; warnings alone pass.
  test [pattern...]
               Run the game's scenario tests headless (Vitest). --json: summary.
  map <sub>    Create, edit and inspect maps. \`flagstone map --help\` lists:
               new, fill, rect, line, stamp, place, remove, script, ascii,
               render, check, info.
  import-tiled <file.tmj> --as <name>
               Convert a Tiled map and its tilesets into content files.
               \`flagstone import-tiled --help\` explains layer names.
  db migrate|backup [dir]
               Apply database migrations, or back the database up.
  admin <command...> [--dir <game>]
               Run an admin command (kick, ban, teleport, save, ...) on the
               running dev server of that game.
  inspect <query...> [--dir <game>]
               Query the running dev server: players, instances, at x y,
               entity <id>.
  screenshot [dir] [--as <name>] [--out <file>]
               Log in as a test user in headless Chromium and save a PNG of
               the client (the running dev server, or one started for it).
  capture <script> [dir] [--out <dir>] [--webm <file>]
               Play the game from a script (the browser player and bots) and
               save PNG stills and GIFs; failed checks exit non-zero.
  schema [name] [--dir <game>] [--out <dir>]
               JSON Schemas of the game's file formats, modules included.
  content list|show|new [type] [name|id] [--dir <game>]
               List, show or create content objects (items, npcs, sprites, ...).
  module new <id> [--dir <game>]
               Scaffold a game-local module (shared, server, client, test, README).
  art inspect|tileset|sprite <png>
               Look at an image (grid, palette, numbered contact sheet), or
               add it to the game as a tileset or sprite sheet.
  docs [topic] [--dir <game>]
               Reference for config, content, entities, modules, cli and
               error codes, generated from the engine and the game's modules.

Every command accepts --json for machine-readable output.
`;

/** The result of running a command: an exit code, or a server that keeps running. */
export type CliResult = { readonly code: number } | { readonly code: 0; readonly running: RunningHost };

function int(value: string | undefined, fallback: number): number | null {
  if (value === undefined) return fallback;
  return /^\d+$/.test(value) ? Number(value) : null;
}

/** Runs `flagstone` with these arguments (without `node` and the script path). */
export async function runCli(argv: readonly string[], io: Io): Promise<CliResult> {
  const json = argv.includes('--json');
  const [command, ...rest] = argv;
  if (command === undefined || command === '--help' || command === '-h' || command === 'help') {
    io.out(USAGE);
    return { code: command === undefined ? 1 : 0 };
  }
  const tools: Readonly<Record<string, readonly [string, (args: readonly string[], io: Io) => Promise<number>]>> = {
    db: [DB_USAGE, dbCommand],
    admin: [ADMIN_USAGE, adminCommand],
    inspect: [INSPECT_USAGE, inspectCommand],
    screenshot: [SCREENSHOT_USAGE, screenshotCommand],
    capture: [CAPTURE_USAGE, captureCommand],
    schema: [SCHEMA_USAGE, schemaCommand],
    content: [CONTENT_USAGE, contentCommand],
    module: [MODULE_USAGE, moduleCommand],
    new: [NEW_USAGE, newCommand],
    test: [TEST_USAGE, testCommand],
    art: [ART_USAGE, artCommand],
    build: [BUILD_USAGE, buildCommand],
    docs: [
      DOCS_USAGE,
      docsCommand({
        '': USAGE,
        map: MAP_USAGE,
        'import-tiled': IMPORT_TILED_USAGE,
        db: DB_USAGE,
        admin: ADMIN_USAGE,
        inspect: INSPECT_USAGE,
        screenshot: SCREENSHOT_USAGE,
        capture: CAPTURE_USAGE,
        schema: SCHEMA_USAGE,
        content: CONTENT_USAGE,
        module: MODULE_USAGE,
        new: NEW_USAGE,
        test: TEST_USAGE,
        art: ART_USAGE,
        build: BUILD_USAGE,
        start: START_USAGE,
        docs: DOCS_USAGE,
      }),
    ],
  };
  const tool = tools[command];
  if (tool !== undefined) {
    const [usage, run] = tool;
    if (rest.includes('--help') || rest.includes('-h')) {
      io.out(usage);
      return { code: 0 };
    }
    try {
      return { code: await run(rest, io) };
    } catch (error) {
      if (!(error instanceof UsageError)) throw error;
      return {
        code: reportFailure(io, json, {
          code: 'TWC005',
          message: error.message,
          fix: error.fix === usage ? `Run \`flagstone ${command} --help\` for the usage.` : error.fix,
        }),
      };
    }
  }
  if (command === 'validate' || command === 'map' || command === 'import-tiled') {
    try {
      if (command === 'map') return { code: await mapCommand(rest, io) };
      if (command === 'import-tiled') {
        if (rest.includes('--help') || rest.includes('-h')) {
          io.out(IMPORT_TILED_USAGE);
          return { code: 0 };
        }
        return { code: await importTiledCommand(rest, io) };
      }
      const args = parse(rest, {}, USAGE);
      return { code: await validate(args.positionals[0] ?? '.', json, io) };
    } catch (error) {
      if (!(error instanceof UsageError)) throw error;
      return {
        code: reportFailure(io, json, {
          code: 'TWC005',
          message: error.message,
          fix:
            error.fix === MAP_USAGE
              ? 'Run `flagstone map --help` for the usage.'
              : error.fix === USAGE
                ? 'Run `flagstone --help` for the usage.'
                : error.fix === IMPORT_TILED_USAGE
                  ? 'Run `flagstone import-tiled --help` for the usage.'
                  : error.fix,
        }),
      };
    }
  }
  if (command === 'start') {
    if (rest.includes('--help') || rest.includes('-h')) {
      io.out(START_USAGE);
      return { code: 0 };
    }
    let options: ReturnType<typeof startOptions>;
    try {
      options = startOptions(rest, process.env);
    } catch (error) {
      if (!(error instanceof UsageError)) throw error;
      return {
        code: reportFailure(io, json, {
          code: 'TWC005',
          message: error.message,
          fix: 'Run `flagstone start --help` for the usage.',
        }),
      };
    }
    const result = await start(
      {
        ...options,
        ...(io.input === undefined ? {} : { console: io.input }),
        ...(io.exit === undefined ? {} : { onExit: io.exit }),
      },
      io,
    );
    return typeof result === 'number' ? { code: result } : { code: 0, running: result };
  }
  if (command !== 'dev') {
    return {
      code: reportFailure(io, json, {
        code: 'TWC001',
        message: `Unknown command '${command}'.`,
        fix: 'Run `flagstone --help` for the list of commands.',
      }),
    };
  }
  let parsed: ReturnType<
    typeof parseArgs<{
      options: {
        port: { type: 'string' };
        host: { type: 'string' };
        seed: { type: 'string' };
        db: { type: 'string' };
        'linger-ms': { type: 'string' };
        'lag-ms': { type: 'string' };
        'rebuild-client': { type: 'boolean' };
        'no-watch': { type: 'boolean' };
        json: { type: 'boolean' };
      };
      allowPositionals: true;
    }>
  >;
  try {
    parsed = parseArgs({
      args: [...rest],
      options: {
        port: { type: 'string' },
        host: { type: 'string' },
        seed: { type: 'string' },
        db: { type: 'string' },
        'linger-ms': { type: 'string' },
        'lag-ms': { type: 'string' },
        'rebuild-client': { type: 'boolean' },
        'no-watch': { type: 'boolean' },
        json: { type: 'boolean' },
      },
      allowPositionals: true,
    });
  } catch (error) {
    return {
      code: reportFailure(io, json, {
        code: 'TWC005',
        message: error instanceof Error ? error.message : String(error),
        fix: USAGE,
      }),
    };
  }
  const port = int(parsed.values.port, 3000);
  const seed = int(parsed.values.seed, 1);
  if (port === null || port > 65535) {
    return {
      code: reportFailure(io, json, {
        code: 'TWC005',
        message: `--port must be a number from 0 to 65535.`,
        fix: 'For example: --port 3000',
      }),
    };
  }
  const lingerMs = parsed.values['linger-ms'] === undefined ? undefined : int(parsed.values['linger-ms'], 0);
  if (lingerMs === null || (lingerMs !== undefined && lingerMs > 600_000)) {
    return {
      code: reportFailure(io, json, {
        code: 'TWC005',
        message: '--linger-ms must be a number from 0 to 600000.',
        fix: 'For example: --linger-ms 10000',
      }),
    };
  }
  const lagMs = parsed.values['lag-ms'] === undefined ? undefined : int(parsed.values['lag-ms'], 0);
  if (lagMs === null || (lagMs !== undefined && lagMs > 10_000)) {
    return {
      code: reportFailure(io, json, {
        code: 'TWC005',
        message: '--lag-ms must be a number from 0 to 10000.',
        fix: 'For example: --lag-ms 200',
      }),
    };
  }
  if (seed === null) {
    return {
      code: reportFailure(io, json, {
        code: 'TWC005',
        message: '--seed must be a whole number.',
        fix: 'For example: --seed 42',
      }),
    };
  }
  const result = await dev(
    {
      dir: parsed.positionals[0] ?? '.',
      port,
      host: parsed.values.host ?? '127.0.0.1',
      seed,
      json,
      ...(parsed.values.db === undefined ? {} : { db: parsed.values.db }),
      ...(lingerMs === undefined ? {} : { lingerMs }),
      ...(lagMs === undefined ? {} : { lagMs }),
      ...(parsed.values['rebuild-client'] === true ? { rebuildClient: true } : {}),
      ...(parsed.values['no-watch'] === true ? { watch: false } : {}),
      ...(io.input === undefined ? {} : { console: io.input }),
      ...(io.exit === undefined ? {} : { onExit: io.exit }),
    },
    io,
  );
  return typeof result === 'number' ? { code: result } : { code: 0, running: result };
}
