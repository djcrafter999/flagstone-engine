import { z } from 'zod';
import { GameConfigSchema } from './config.ts';
import {
  ChunkFileSchema,
  EntitiesFileSchema,
  MapFileSchema,
  PrefabFileSchema,
  SpriteFileSchema,
  TilesetFileSchema,
} from './content.ts';
import type { MapId, SpriteId, TilesetId } from './ids.ts';
import { lineOfOffset, lineOfPointer } from './json-locate.ts';
import { dirOf, joinPath } from './paths.ts';
import type { Problem } from './problems.ts';
import { chunkKey, emptyProject, type MapDef, type Project, type ProjectSource } from './project.ts';

const NAME = '[a-z0-9_-]+';
const TILESET = new RegExp(`^content/tilesets/(${NAME})\\.tileset\\.json$`);
const SPRITE = new RegExp(`^content/sprites/(${NAME})\\.sprite\\.json$`);
const PREFAB = new RegExp(`^content/prefabs/(${NAME})\\.prefab\\.json$`);
const MAP_FILE = new RegExp(`^content/maps/(${NAME})/map\\.json$`);
const ENTITIES = new RegExp(`^content/maps/(${NAME})/entities\\.json$`);
const CHUNK = new RegExp(`^content/maps/(${NAME})/chunks/(-?\\d+)/(\\d+)_(\\d+)\\.json$`);
const CORE_DIRS = /^content\/(tilesets|sprites|prefabs|maps)\//;

const CONTENT = new RegExp(`^content/(${NAME})/(${NAME})\\.json$`);

/** What the enabled modules add to the content formats. */
export interface LoadProjectOptions {
  /** Module content types by folder name (`items`), each with its zod schema. */
  readonly contentTypes?: Readonly<Record<string, z.ZodType>>;
}

/** A loaded project and what was wrong with its files. */
export interface LoadProjectResult {
  /** Null when the config itself is unusable. */
  readonly project: Project | null;
  readonly problems: Problem[];
}

const pointer = (path: readonly PropertyKey[]): string => `/${path.map(String).join('/')}`;

/** Parses a JSON file, reporting TW1012 (bad JSON) or TW1001 (schema) problems with lines. */
function parseFile<S extends z.ZodType>(
  file: string,
  text: string,
  schema: S,
  problems: Problem[],
): z.output<S> | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const lineMatch = /line (\d+)/.exec(message);
    const posMatch = /position (\d+)/.exec(message);
    const line =
      lineMatch !== null
        ? Number(lineMatch[1])
        : posMatch !== null
          ? lineOfOffset(text, Number(posMatch[1]))
          : undefined;
    problems.push({
      code: 'TW1012',
      severity: 'error',
      file,
      path: '/',
      ...(line === undefined ? {} : { line }),
      message: `Not valid JSON: ${message}`,
      fix: 'Fix the JSON syntax (look for a missing comma, quote or bracket near this line).',
    });
    return undefined;
  }
  const parsed = schema.safeParse(raw);
  if (parsed.success) return parsed.data;
  for (const issue of parsed.error.issues) {
    const path = pointer(issue.path);
    const line = lineOfPointer(text, path) ?? lineOfPointer(text, pointer(issue.path.slice(0, -1)));
    problems.push({
      code: 'TW1001',
      severity: 'error',
      file,
      path,
      ...(line === undefined ? {} : { line }),
      message: issue.message,
      fix: 'Change the value to match the format in docs/03-content-and-maps.md.',
    });
  }
  return undefined;
}

/**
 * Loads a project from its source files. Reports every problem it can
 * find while parsing; cross-references are checked by `validateProject`.
 */
export function loadProject(source: ProjectSource, options: LoadProjectOptions = {}): LoadProjectResult {
  const problems: Problem[] = [];
  const config = GameConfigSchema.safeParse(source.config);
  if (!config.success) {
    for (const issue of config.error.issues) {
      problems.push({
        code: 'TW1001',
        severity: 'error',
        file: source.configFile,
        path: pointer(issue.path),
        message: issue.message,
        fix: 'Change the value in defineGame({...}) to match docs/03-content-and-maps.md.',
      });
    }
  }
  const gameId = config.success ? config.data.id : 'game';
  const project = emptyProject(
    config.success
      ? config.data
      : GameConfigSchema.parse({
          id: 'invalid',
          name: 'x',
          tileSize: 1,
          startMap: 'invalid:map',
          startPosition: { x: 0, y: 0 },
          player: { sprite: 'invalid:sprite' },
        }),
    source.configFile,
  );
  for (const [path, info] of source.images) project.images.set(path, info);
  for (const path of source.assets ?? []) project.assets.add(path);

  const files = [...source.files.keys()].sort();
  const mapFor = (name: string): MapDef | undefined => project.maps.get(`${gameId}:${name}`);
  const imagePathOf = (file: string, image: string): string => {
    const resolved = joinPath(dirOf(file), image);
    if (resolved === null) {
      problems.push({
        code: 'TW1014',
        severity: 'error',
        file,
        path: '/image',
        message: `Image path '${image}' leaves the project folder.`,
        fix: 'Keep images inside the project, next to the JSON file.',
      });
      return image;
    }
    return resolved;
  };

  // map.json first, so chunks and entities can attach to their maps.
  for (const file of files) {
    const text = source.files.get(file) ?? '';
    project.sources.set(file, text);
    const m = MAP_FILE.exec(file);
    if (m === null) continue;
    const id = `${gameId}:${m[1]}` as MapId;
    const meta = parseFile(file, text, MapFileSchema, problems);
    if (meta === undefined) {
      project.broken.add(`maps:${id}`);
      continue;
    }
    project.maps.set(id, { id, dir: dirOf(file), meta, chunks: new Map(), entities: [] });
  }

  for (const file of files) {
    const text = source.files.get(file) ?? '';
    const [tm, sm, pm, em, cm] = [TILESET, SPRITE, PREFAB, ENTITIES, CHUNK].map((r) => r.exec(file));
    if (tm) {
      const t = parseFile(file, text, TilesetFileSchema, problems);
      if (t === undefined) project.broken.add(`tilesets:${gameId}:${tm[1]}`);
      else
        project.tilesets.set(`${gameId}:${tm[1]}`, {
          ...t,
          id: `${gameId}:${tm[1]}` as TilesetId,
          file,
          imagePath: imagePathOf(file, t.image),
        });
    } else if (sm) {
      const s = parseFile(file, text, SpriteFileSchema, problems);
      if (s === undefined) project.broken.add(`sprites:${gameId}:${sm[1]}`);
      else
        project.sprites.set(`${gameId}:${sm[1]}`, {
          ...s,
          id: `${gameId}:${sm[1]}` as SpriteId,
          file,
          imagePath: imagePathOf(file, s.image),
        });
    } else if (pm) {
      const p = parseFile(file, text, PrefabFileSchema, problems);
      if (p === undefined) project.broken.add(`prefabs:${gameId}:${pm[1]}`);
      else project.prefabs.set(`${gameId}:${pm[1]}`, { ...p, id: `${gameId}:${pm[1]}`, file });
    } else if (em) {
      const map = mapFor(em[1] ?? '');
      if (map === undefined) {
        if (!project.maps.has(`${gameId}:${em[1]}`) && !files.includes(`content/maps/${em[1]}/map.json`))
          missingMapJson(file, problems);
        continue;
      }
      const e = parseFile(file, text, EntitiesFileSchema, problems);
      if (e !== undefined) map.entities = e;
    } else if (cm) {
      const map = mapFor(cm[1] ?? '');
      if (map === undefined) {
        if (!files.includes(`content/maps/${cm[1]}/map.json`)) missingMapJson(file, problems);
        continue;
      }
      const c = parseFile(file, text, ChunkFileSchema, problems);
      if (c === undefined) continue;
      const data = new Map<string, number[]>();
      for (const [layer, rows] of Object.entries(c.layers)) data.set(layer, rows.flat());
      map.chunks.set(chunkKey(Number(cm[2]), Number(cm[3]), Number(cm[4])), data);
    } else if (MAP_FILE.test(file)) {
      // handled above
    } else if (CONTENT.test(file) && !CORE_DIRS.test(file)) {
      loadContentFile(file, text, gameId, options.contentTypes ?? {}, project, problems);
    } else if (CORE_DIRS.test(file)) {
      problems.push({
        code: 'TW1024',
        severity: 'warning',
        file,
        path: '/',
        message: 'This file is not a recognised content file and is ignored.',
        fix: `Use the names <name>.tileset.json, <name>.sprite.json, <name>.prefab.json, or maps/<name>/{map.json, entities.json, chunks/<floor>/<cx>_<cy>.json}, with <name> in lowercase letters, digits, _ or -.`,
      });
    }
  }
  return { project: config.success ? project : null, problems };
}

const ContentEnvelope = z.looseObject({ id: z.string().optional(), $schema: z.string().optional() });

/** Loads `content/<type>/<name>.json`: one object (ID `<game>:<name>`) or an array of objects with `id`. */
function loadContentFile(
  file: string,
  text: string,
  gameId: string,
  types: Readonly<Record<string, z.ZodType>>,
  project: Project,
  problems: Problem[],
): void {
  const m = CONTENT.exec(file);
  const type = m?.[1] ?? '';
  const name = m?.[2] ?? '';
  const schema = types[type];
  if (schema === undefined) {
    problems.push({
      code: 'TW1211',
      severity: 'warning',
      file,
      path: '/',
      message: `No enabled module has a content type '${type}', so this file is ignored.`,
      fix: `Enable the module that defines '${type}' in flagstone.config.ts, or move the file.`,
    });
    return;
  }
  const raw = parseFile(file, text, z.unknown(), problems);
  if (raw === undefined) {
    project.broken.add(`${type}:${gameId}:${name}`);
    return;
  }
  const items: { value: unknown; path: string; id: string | undefined }[] = Array.isArray(raw)
    ? raw.map((value, i) => {
        const env = ContentEnvelope.safeParse(value);
        return { value, path: `/${i}`, id: env.success ? env.data.id : undefined };
      })
    : [{ value: raw, path: '', id: `${gameId}:${name}` }];
  const store = project.content.get(type) ?? new Map();
  project.content.set(type, store);
  for (const item of items) {
    const add = (code: string, path: string, message: string, fix: string): void => {
      // Edits must not rewrite an array file whose broken objects they would drop.
      if (Array.isArray(raw)) project.broken.add(`file:${file}`);
      const line = lineOfPointer(text, path || '/');
      problems.push({
        code,
        severity: 'error',
        file,
        path: path || '/',
        ...(line === undefined ? {} : { line }),
        message,
        fix,
      });
    };
    const env = ContentEnvelope.safeParse(item.value);
    const given = env.success ? env.data.id : undefined;
    let id = item.id;
    if (Array.isArray(raw)) {
      if (id === undefined) {
        add(
          'TW1210',
          `${item.path}/id`,
          'Each object in an array file needs an `id`.',
          `Add "id": "${gameId}:<name>".`,
        );
        continue;
      }
      if (!id.includes(':')) id = `${gameId}:${id}`;
    } else if (given !== undefined && given !== id) {
      add(
        'TW1210',
        '/id',
        `The ID '${given}' does not match the file name, which gives '${id}'.`,
        `Rename the file or remove the id field.`,
      );
      continue;
    }
    if (id === undefined) continue;
    if (store.has(id) || project.broken.has(`${type}:${id}`)) {
      add('TW1214', item.path, `${type} '${id}' is defined twice.`, 'Give one of them another ID.');
      continue;
    }
    const body = env.success
      ? Object.fromEntries(Object.entries(env.data).filter(([k]) => k !== 'id' && k !== '$schema'))
      : item.value;
    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      project.broken.add(`${type}:${id}`);
      for (const issue of parsed.error.issues)
        add(
          'TW1001',
          `${item.path}/${issue.path.map(String).join('/')}`.replace(/\/$/, ''),
          issue.message,
          `Change the value to match the '${type}' format in the module's README.`,
        );
      continue;
    }
    store.set(id, { id, value: parsed.data, raw: item.value, file, path: item.path || '/' });
  }
}

function missingMapJson(file: string, problems: Problem[]): void {
  problems.push({
    code: 'TW1030',
    severity: 'error',
    file,
    path: '/',
    message: 'This map folder has no map.json, so the map does not exist.',
    fix: 'Create the map with `flagstone map new`, or remove the folder.',
  });
}
