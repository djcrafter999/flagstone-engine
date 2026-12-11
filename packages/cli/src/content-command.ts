import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import {
  formatProblem,
  PrefabFileSchema,
  type Problem,
  type Project,
  SpriteFileSchema,
  skeleton,
  TilesetFileSchema,
  toJson,
  unknownRefFix,
} from '@flagstone-engine/schema';
import { openProject, readProjectSource } from '@flagstone-engine/server';
import type { z } from 'zod';
import { parse, positional, str, UsageError } from './args.ts';
import { configModules } from './game-info.ts';
import { type Io, reportFailure, reportOk, reportProblems } from './output.ts';

export const CONTENT_USAGE = `Usage: flagstone content <list|show|new> [args] [--dir <game>] [--json]

  content list [type]            every content ID, by type, with its file
  content show <type> <id>       one object as the game reads it (defaults filled in)
  content new <type> <name>      create content/<type>/<name>.json (or the core file)
          --from <id>            start from a copy of an existing object
          --set <json>           JSON object merged over the start (e.g. '{"name":"Wolf"}')
          --force                replace an existing file
          --dry-run              print the object without writing it

Types: tilesets, sprites, prefabs (core; maps use \`flagstone map new\`) and
the content types of the game's modules (\`flagstone docs content\`).
Singular names work too (npc for npcs). IDs may leave out the game prefix.
New objects are checked like \`flagstone validate\`; a new file with errors
is removed again and the errors are printed.
`;

/** Where each core content type lives and its schema. */
const CORE: Readonly<Record<string, { readonly schema: z.ZodType; readonly file: (name: string) => string }>> = {
  tilesets: { schema: TilesetFileSchema, file: (n) => `content/tilesets/${n}.tileset.json` },
  sprites: { schema: SpriteFileSchema, file: (n) => `content/sprites/${n}.sprite.json` },
  prefabs: { schema: PrefabFileSchema, file: (n) => `content/prefabs/${n}.prefab.json` },
};

interface TypeInfo {
  readonly type: string;
  readonly schema: z.ZodType | undefined;
  readonly file: (name: string) => string;
}

function moduleTypes(config: unknown): Record<string, z.ZodType> {
  const out: Record<string, z.ZodType> = {};
  for (const def of configModules(config)) Object.assign(out, def.contentTypes ?? {});
  return out;
}

/** Every content type of the game: core and module, by name. */
function allTypes(config: unknown): Map<string, TypeInfo> {
  const types = new Map<string, TypeInfo>();
  for (const [type, c] of Object.entries(CORE)) types.set(type, { type, schema: c.schema, file: c.file });
  types.set('maps', { type: 'maps', schema: undefined, file: (n) => `content/maps/${n}/map.json` });
  for (const [type, schema] of Object.entries(moduleTypes(config)))
    types.set(type, { type, schema, file: (n) => `content/${type}/${n}.json` });
  return types;
}

function findType(types: Map<string, TypeInfo>, name: string): TypeInfo {
  const found = types.get(name) ?? types.get(`${name}s`) ?? types.get(name.replace(/s$/, ''));
  if (found !== undefined) return found;
  throw new ContentError(
    'TWC033',
    `Unknown content type '${name}'.`,
    unknownRefFix('content type', name, types.keys()),
  );
}

class ContentError extends Error {
  readonly code: string;
  readonly fix: string;
  constructor(code: string, message: string, fix: string) {
    super(message);
    this.code = code;
    this.fix = fix;
  }
}

/** The IDs of one type in a loaded project. */
function idsOf(project: Project, type: string): string[] {
  if (type === 'tilesets') return [...project.tilesets.keys()];
  if (type === 'sprites') return [...project.sprites.keys()];
  if (type === 'prefabs') return [...project.prefabs.keys()];
  if (type === 'maps') return [...project.maps.keys()];
  return [...(project.content.get(type)?.keys() ?? [])];
}

interface Entry {
  readonly id: string;
  readonly file: string;
  readonly value: unknown;
}

function entriesOf(project: Project, type: string): Entry[] {
  const without = <T extends object>(v: T, keys: readonly string[]): Record<string, unknown> =>
    Object.fromEntries(Object.entries(v).filter(([k]) => !keys.includes(k)));
  if (type === 'tilesets')
    return [...project.tilesets.values()].map((t) => ({
      id: t.id,
      file: t.file,
      value: without(t, ['id', 'file', 'imagePath']),
    }));
  if (type === 'sprites')
    return [...project.sprites.values()].map((s) => ({
      id: s.id,
      file: s.file,
      value: without(s, ['id', 'file', 'imagePath']),
    }));
  if (type === 'prefabs')
    return [...project.prefabs.values()].map((p) => ({ id: p.id, file: p.file, value: without(p, ['id', 'file']) }));
  if (type === 'maps')
    return [...project.maps.values()].map((m) => ({
      id: m.id,
      file: `${m.dir}/map.json`,
      value: { ...m.meta, entities: m.entities.length, chunks: m.chunks.size },
    }));
  return [...(project.content.get(type)?.values() ?? [])].map((e) => ({
    id: e.id,
    file: e.path === '/' ? e.file : `${e.file}#${e.path}`,
    value: e.value,
  }));
}

const fullId = (project: Project, id: string): string => (id.includes(':') ? id : `${project.config.id}:${id}`);

async function loaded(dir: string): Promise<{ project: Project; scripts: string[] }> {
  const opened = await openProject(dir);
  if (opened.project === null)
    throw new ContentError(
      'TWC030',
      `The game could not be loaded:\n${opened.problems
        .filter((p) => p.severity === 'error')
        .map(formatProblem)
        .join('\n')}`,
      'Fix the problems (`flagstone validate`), then run this again.',
    );
  return { project: opened.project, scripts: opened.scripts.map((s) => s.id) };
}

async function list(dir: string, typeName: string | undefined, json: boolean, io: Io): Promise<number> {
  const { project } = await loaded(dir);
  const types = allTypes(project.config);
  const wanted = typeName === undefined ? [...types.keys()] : [findType(types, typeName).type];
  const result: Record<string, { id: string; file: string }[]> = {};
  for (const type of wanted) result[type] = entriesOf(project, type).map((e) => ({ id: e.id, file: e.file }));
  const text = Object.entries(result)
    .map(([type, list]) =>
      [`${type} (${list.length})`, ...list.map((e) => `  ${e.id.padEnd(28)} ${e.file}`)].join('\n'),
    )
    .join('\n');
  return reportOk(io, json, { content: result }, text);
}

async function show(dir: string, typeName: string, id: string, json: boolean, io: Io): Promise<number> {
  const { project } = await loaded(dir);
  const info = findType(allTypes(project.config), typeName);
  const want = fullId(project, id);
  const entry = entriesOf(project, info.type).find((e) => e.id === want);
  if (entry === undefined)
    throw new ContentError(
      'TWC034',
      `No ${info.type} '${want}'.`,
      unknownRefFix(info.type, want, idsOf(project, info.type)),
    );
  return reportOk(io, json, { type: info.type, ...entry }, `${entry.id} (${entry.file})\n${toJson(entry.value)}`);
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Raw JSON of an existing object, as written in its file (no defaults added). */
function rawSource(gameDir: string, entry: Entry): unknown {
  const [file, pointer] = entry.file.split('#');
  const raw: unknown = JSON.parse(readFileSync(join(gameDir, file ?? ''), 'utf8'));
  if (pointer === undefined) return raw;
  const index = Number(pointer.slice(1));
  const item: unknown = Array.isArray(raw) ? raw[index] : undefined;
  if (!isRecord(item)) return item;
  const { id: _id, ...rest } = item;
  return rest;
}

async function create(dir: string, args: ReturnType<typeof parse>, json: boolean, io: Io): Promise<number> {
  const typeName = positional(args, 1, 'type', CONTENT_USAGE);
  const name = positional(args, 2, 'name', CONTENT_USAGE);
  if (!/^[a-z0-9_-]+$/.test(name))
    throw new UsageError(`'${name}' is not a valid name.`, 'Use lowercase letters, digits, _ or -.');
  const read = await readProjectSource(dir);
  if ('problems' in read) return reportProblems(io, json, read.problems);
  const info = findType(allTypes(read.source.config), typeName);
  if (info.schema === undefined)
    throw new ContentError(
      'TWC033',
      'Maps are not made with `content new`.',
      'Run `flagstone map new <name> --width <w> --height <h>`.',
    );
  const { project, scripts } = await loaded(dir);
  const file = info.file(name);
  const gameDir = resolve(dir);
  const path = join(gameDir, file);
  if (existsSync(path) && args.values['force'] !== true)
    throw new ContentError('TWC035', `${file} already exists.`, 'Pick another name, or pass --force to replace it.');
  const pickRef = (type: string): string | undefined => (type === 'scripts' ? scripts[0] : idsOf(project, type)[0]);
  let value: unknown;
  const from = str(args.values['from']);
  if (from !== undefined) {
    const want = fullId(project, from);
    const entry = entriesOf(project, info.type).find((e) => e.id === want);
    if (entry === undefined)
      throw new ContentError(
        'TWC034',
        `No ${info.type} '${want}' to copy.`,
        unknownRefFix(info.type, want, idsOf(project, info.type)),
      );
    value = rawSource(gameDir, entry);
  } else value = skeleton(info.schema, name, pickRef);
  const set = str(args.values['set']);
  if (set !== undefined) {
    let patch: unknown;
    try {
      patch = JSON.parse(set);
    } catch (error) {
      throw new UsageError(
        `--set is not JSON: ${error instanceof Error ? error.message : String(error)}`,
        `For example: --set '{"name":"Wolf"}'`,
      );
    }
    if (!isRecord(patch) || !isRecord(value))
      throw new UsageError('--set must be a JSON object.', `For example: --set '{"name":"Wolf"}'`);
    value = { ...value, ...patch };
  }
  const text = toJson(value);
  if (args.values['dry-run'] === true) return reportOk(io, json, { file, value, written: false }, `${file}\n${text}`);
  const old = existsSync(path) ? readFileSync(path, 'utf8') : undefined;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  const opened = await openProject(dir);
  const mine = opened.problems.filter((p: Problem) => p.file === file);
  if (mine.some((p) => p.severity === 'error')) {
    if (old === undefined) rmSync(path);
    else writeFileSync(path, old);
    return reportProblems(io, json, mine, { file, value, written: false });
  }
  const id = `${project.config.id}:${name}`;
  return reportOk(
    io,
    json,
    { file, id, value, written: true, problems: mine },
    `Created ${id} in ${file}:\n${text}${mine.length > 0 ? `\n${mine.map((p) => `${p.code} ${p.message}`).join('\n')}` : ''}`,
  );
}

export async function contentCommand(args: readonly string[], io: Io): Promise<number> {
  const p = parse(
    args,
    {
      dir: { type: 'string' },
      from: { type: 'string' },
      set: { type: 'string' },
      force: { type: 'boolean' },
      'dry-run': { type: 'boolean' },
    },
    CONTENT_USAGE,
  );
  const json = p.values['json'] === true;
  const dir = str(p.values['dir']) ?? '.';
  const sub = p.positionals[0];
  try {
    if (sub === 'list') return await list(dir, p.positionals[1], json, io);
    if (sub === 'show')
      return await show(dir, positional(p, 1, 'type', CONTENT_USAGE), positional(p, 2, 'id', CONTENT_USAGE), json, io);
    if (sub === 'new') return await create(dir, p, json, io);
  } catch (error) {
    if (error instanceof ContentError)
      return reportFailure(io, json, { code: error.code, message: error.message, fix: error.fix });
    throw error;
  }
  throw new UsageError(
    sub === undefined ? 'Missing <list|show|new>.' : `Unknown content command '${sub}'.`,
    CONTENT_USAGE,
  );
}
