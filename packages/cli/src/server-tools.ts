import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { GameIdSchema } from '@flagstone-engine/schema';
import { readProjectSource, SqliteStorage, StorageError } from '@flagstone-engine/server';
import { z } from 'zod';
import { parse, str, UsageError } from './args.ts';
import { type Io, reportFailure, reportOk } from './output.ts';

export const DB_USAGE = `Usage: flagstone db <migrate|backup> [dir] [options]

  db migrate [dir]   Apply pending schema migrations to the game's database.
                     --db <path>  Database file (default <dir>/data/<game id>.db)
                     --dry-run    Only report the pending migrations
  db backup [dir]    Copy the database, even while the server runs.
                     --db <path>  Database file (default <dir>/data/<game id>.db)
                     --out <path> Backup file (default <dir>/data/backups/<id>-<time>.db)

All take --json.
`;

export const ADMIN_USAGE = `Usage: flagstone admin <command...> [--dir <game>] [--json]

Runs an admin command on the server running that game (dev or start), as the admin
"cli": kick, ban, unban, teleport, setrole, save, shutdown, help.
Example: flagstone admin kick bob spamming
`;

export const INSPECT_USAGE = `Usage: flagstone inspect <query...> [--dir <game>] [--json]

Queries the dev server running that game:
  players                       who is online or lingering, and where
  instances                     running map instances
  at <x> <y> [floor] [map]      tiles and entities on a tile (default: start map)
  entity <id>                   every component of an entity
`;

/** What `flagstone dev` writes to `<game>/data/admin.json` so the CLI can reach it. */
const AdminFileSchema = z.object({ url: z.string().url(), token: z.string().min(16), pid: z.number().int() });
export type AdminFile = z.infer<typeof AdminFileSchema>;

export function adminFilePath(gameDir: string): string {
  return join(resolve(gameDir), 'data', 'admin.json');
}

/** A random token for the local admin endpoint. */
export function newAdminToken(): string {
  return randomBytes(24).toString('base64url');
}

/** Writes `data/admin.json` for a running server (owner-only); returns a function that removes it again. */
export function writeAdminFile(gameDir: string, url: string, token: string): () => void {
  const path = adminFilePath(gameDir);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify({ url, token, pid: process.pid }, null, 2)}\n`, { mode: 0o600 });
  chmodSync(path, 0o600);
  return () => {
    try {
      const current = AdminFileSchema.safeParse(JSON.parse(readFileSync(path, 'utf8')));
      if (current.success && current.data.token === token) rmSync(path);
    } catch {
      // Already gone.
    }
  };
}

const NO_SERVER = {
  code: 'TWC010',
  fix: 'Start it with `flagstone dev <dir>`, or pass the game folder with --dir.',
};

function readAdminFile(gameDir: string): AdminFile | null {
  try {
    const parsed = AdminFileSchema.safeParse(JSON.parse(readFileSync(adminFilePath(gameDir), 'utf8')));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** The URL of the game's running dev server, if one answers its health check. */
export async function runningServerUrl(gameDir: string): Promise<string | undefined> {
  const file = readAdminFile(gameDir);
  if (file === null) return undefined;
  try {
    const response = await fetch(new URL('/health', file.url), { signal: AbortSignal.timeout(2000) });
    return response.ok ? file.url : undefined;
  } catch {
    return undefined;
  }
}

/** Where a server's admin endpoint is: a game folder (its `data/admin.json`), or its URL and token. */
export type AdminTarget = string | { readonly url: string; readonly token: string };

async function callServer(
  target: AdminTarget,
  path: string,
  body: unknown,
): Promise<{ status: number; body: unknown } | null> {
  const file = typeof target === 'string' ? readAdminFile(target) : target;
  if (file === null) return null;
  try {
    const response = await fetch(new URL(path, file.url), {
      method: 'POST',
      headers: { authorization: `Bearer ${file.token}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  } catch {
    return null;
  }
}

const CommandReply = z.object({ ok: z.boolean(), output: z.string() });
const InspectReply = z.union([
  z.object({ ok: z.literal(true), result: z.unknown() }),
  z.object({ ok: z.literal(false), error: z.string(), fix: z.string() }),
]);

/** `flagstone admin <command...>`. */
/** Runs one admin command line on the game's running dev server. */
export async function runAdminLine(target: AdminTarget, line: string): Promise<{ ok: boolean; output: string }> {
  const reply = await callServer(target, '/admin/command', { line });
  if (reply === null) return { ok: false, output: 'no running dev server for this game' };
  const parsed = CommandReply.safeParse(reply.body);
  return parsed.success ? parsed.data : { ok: false, output: `the server refused the request (HTTP ${reply.status})` };
}

export async function adminCommand(args: readonly string[], io: Io): Promise<number> {
  const p = parse(args, { dir: { type: 'string' } }, ADMIN_USAGE);
  const json = p.values['json'] === true;
  const dir = str(p.values['dir']) ?? '.';
  if (p.positionals.length === 0) throw new UsageError('Name a command.', ADMIN_USAGE);
  const line = p.positionals.join(' ');
  const reply = await callServer(dir, '/admin/command', { line });
  if (reply === null)
    return reportFailure(io, json, { ...NO_SERVER, message: `No running dev server found for ${resolve(dir)}.` });
  const parsed = CommandReply.safeParse(reply.body);
  if (!parsed.success)
    return reportFailure(io, json, {
      code: 'TWC011',
      message: `The server refused the request (HTTP ${reply.status}).`,
      fix: 'Restart `flagstone dev`; it writes a new data/admin.json.',
    });
  if (!parsed.data.ok)
    return reportFailure(io, json, {
      code: 'TWC012',
      message: parsed.data.output,
      fix: 'Run `flagstone admin help`.',
    });
  return reportOk(io, json, { command: line, output: parsed.data.output }, parsed.data.output);
}

/** `flagstone inspect <query...>`. */
export async function inspectCommand(args: readonly string[], io: Io): Promise<number> {
  const p = parse(args, { dir: { type: 'string' } }, INSPECT_USAGE);
  const json = p.values['json'] === true;
  const dir = str(p.values['dir']) ?? '.';
  if (p.positionals.length === 0) throw new UsageError('Name a query.', INSPECT_USAGE);
  const reply = await callServer(dir, '/admin/inspect', { args: p.positionals });
  if (reply === null)
    return reportFailure(io, json, { ...NO_SERVER, message: `No running dev server found for ${resolve(dir)}.` });
  const parsed = InspectReply.safeParse(reply.body);
  if (!parsed.success)
    return reportFailure(io, json, {
      code: 'TWC011',
      message: `The server refused the request (HTTP ${reply.status}).`,
      fix: 'Restart `flagstone dev`; it writes a new data/admin.json.',
    });
  if (!parsed.data.ok)
    return reportFailure(io, json, { code: 'TWC013', message: parsed.data.error, fix: parsed.data.fix });
  return reportOk(
    io,
    json,
    { query: p.positionals, result: parsed.data.result },
    JSON.stringify(parsed.data.result, null, 2),
  );
}

/** The game's default database path, from the config's `id`. */
async function defaultDb(dir: string): Promise<string> {
  const read = await readProjectSource(dir);
  if ('problems' in read)
    throw new UsageError(
      read.problems[0]?.message ?? 'Not a game folder.',
      'Pass --db <path>, or run in a game folder.',
    );
  const id = z.object({ id: GameIdSchema }).safeParse(read.source.config);
  if (!id.success) throw new UsageError('The config has no valid id.', 'Fix flagstone.config.ts, or pass --db <path>.');
  return join(resolve(dir), 'data', `${id.data.id}.db`);
}

function stamp(now: Date): string {
  return now
    .toISOString()
    .replace(/[:.]/g, '-')
    .replace(/-\d{3}Z$/, 'Z');
}

/** `flagstone db migrate|backup`. */
export async function dbCommand(args: readonly string[], io: Io): Promise<number> {
  const [sub, ...rest] = args;
  const p = parse(rest, { db: { type: 'string' }, out: { type: 'string' }, 'dry-run': { type: 'boolean' } }, DB_USAGE);
  const json = p.values['json'] === true;
  const dir = p.positionals[0] ?? '.';
  try {
    const db = str(p.values['db']) ?? (await defaultDb(dir));
    if (sub === 'migrate') {
      const before = SqliteStorage.status(db);
      const pending = before.pending.map((m) => ({ version: m.version, name: m.name }));
      if (p.values['dry-run'] === true || pending.length === 0) {
        const text =
          pending.length === 0
            ? `${db} is at schema version ${before.current}; nothing to do.`
            : `${db} is at version ${before.current}; would apply:\n${pending.map((m) => `  ${m.version} ${m.name}`).join('\n')}`;
        return reportOk(io, json, { db, from: before.current, to: before.current, pending, applied: [] }, text);
      }
      new SqliteStorage({ path: db }).close();
      const after = SqliteStorage.status(db);
      return reportOk(
        io,
        json,
        { db, from: before.current, to: after.current, pending: [], applied: pending },
        `${db}: applied ${pending.map((m) => `${m.version} ${m.name}`).join(', ')}; now at version ${after.current}.`,
      );
    }
    if (sub === 'backup') {
      const out =
        str(p.values['out']) ??
        join(
          resolve(dir),
          'data',
          'backups',
          `${db.replace(/^.*[\\/]/, '').replace(/\.db$/, '')}-${stamp(new Date())}.db`,
        );
      if (!existsSync(db))
        throw new StorageError('TW1100', `cannot open database ${db}: no such file`, 'Check the path, or pass --db.');
      await SqliteStorage.backupFile(db, out);
      return reportOk(io, json, { db, backup: out }, `Backed up ${db} to ${out}.`);
    }
    throw new UsageError(`Unknown db command '${sub ?? ''}'.`, DB_USAGE);
  } catch (error) {
    if (!(error instanceof StorageError)) throw error;
    return reportFailure(io, json, { code: error.code, message: error.message.split('\n')[0] ?? '', fix: error.fix });
  }
}
