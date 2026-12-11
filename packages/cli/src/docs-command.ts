import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  ChunkFileSchema,
  CORE_ENTITY_TYPES,
  codeInfo,
  formatProblem,
  GameConfigSchema,
  MapFileSchema,
  PROBLEM_AREAS,
  PROBLEM_CODES,
  PrefabFileSchema,
  type ProblemArea,
  SpriteFileSchema,
  TilesetFileSchema,
  toJsonSchema,
} from '@flagstone-engine/schema';
import type { ModuleDef } from '@flagstone-engine/sim';
import type { z } from 'zod';
import { parse, str, UsageError } from './args.ts';
import { ENGINE_ROOT, engineModules } from './engine.ts';
import { type GameInfo, readGameInfo } from './game-info.ts';
import { type Io, reportFailure, reportOk } from './output.ts';
import { type FieldDoc, fields, fieldText, typeName } from './schema-text.ts';

export const DOCS_USAGE = `Usage: flagstone docs [topic] [--dir <game>] [--json]

Reference generated from the engine and the modules the game enables.

Topics:
  config               flagstone.config.ts fields
  content              content file formats: core files and module content types
  entities             placed entity types (entities.json) and their props
  modules              enabled modules, and the other modules this engine has
  module <id>          one module: config, content, entities, intents, events,
                       components, then its README (server API, rules)
  cli                  every command's usage
  errors [code|area]   problem codes with explanation and fix

--dir   the game folder (default .); without a config only core topics apply
`;

/** The folder of engine module `id`, from a checkout or the game's node_modules. */
function engineModuleDir(id: string, info: GameInfo | null): string {
  return engineModules(info?.dir).find((m) => m.id === id)?.dir ?? join(ENGINE_ROOT, 'modules', id);
}

interface Topic {
  readonly data: Record<string, unknown>;
  readonly text: string;
}

const json = (schema: z.ZodType): Record<string, unknown> => toJsonSchema(schema);
const fieldsOf = (schema: z.ZodType): FieldDoc[] => fields(json(schema));

function section(title: string, body: string): string {
  return `${title}\n${'-'.repeat(title.length)}\n${body}\n`;
}

function configTopic(info: GameInfo | null): Topic {
  const list = fieldsOf(GameConfigSchema);
  const modules = (info?.modules ?? []).filter((m) => m.configSchema !== undefined);
  const text = [
    section(
      'flagstone.config.ts',
      `export default defineGame({...}) from '@flagstone-engine/schema'. Fields:\n\n${fieldText(list)}`,
    ),
    modules.length === 0
      ? ''
      : `Module configs go next to each module: modules: [[stats, {...}], ...]. See \`flagstone docs module <id>\` for ${modules.map((m) => m.id).join(', ')}.\n`,
  ].join('\n');
  return { data: { fields: list }, text };
}

const CORE_FILES: readonly (readonly [string, string, z.ZodType])[] = [
  ['tileset', 'content/tilesets/<name>.tileset.json (ID <game>:<name>)', TilesetFileSchema],
  ['sprite', 'content/sprites/<name>.sprite.json', SpriteFileSchema],
  ['prefab', 'content/prefabs/<name>.prefab.json', PrefabFileSchema],
  ['map', 'content/maps/<name>/map.json', MapFileSchema],
  ['chunk', 'content/maps/<name>/chunks/<floor>/<cx>_<cy>.json', ChunkFileSchema],
];

function owners(info: GameInfo | null, key: 'contentTypes' | 'entityTypes'): [string, string, z.ZodType][] {
  const out: [string, string, z.ZodType][] = [];
  for (const def of info?.modules ?? [])
    for (const [name, schema] of Object.entries(def[key] ?? {})) out.push([name, def.id, schema]);
  return out.sort(([a], [b]) => a.localeCompare(b));
}

function contentTopic(info: GameInfo | null): Topic {
  const core = CORE_FILES.map(([name, file, schema]) => ({ name, file, fields: fieldsOf(schema) }));
  const types = owners(info, 'contentTypes').map(([name, module, schema]) => ({
    name,
    module,
    file: `content/${name}/<name>.json`,
    fields: fieldsOf(schema),
  }));
  const text = [
    'Content files live under content/. IDs are <game id>:<name>, from the file name.',
    'Every file may carry "$schema" (see `flagstone schema`). Maps are made and edited',
    'with `flagstone map`, not by hand; chunk and entities files are written by it.\n',
    ...core.map((c) => section(`${c.name}: ${c.file}`, fieldText(c.fields))),
    types.length === 0
      ? 'No enabled module adds content types.'
      : 'Module content types: content/<type>/<name>.json holds one object (ID from the file\nname) or an array of objects, each with "id".\n',
    ...types.map((t) => section(`${t.name} (module ${t.module}): ${t.file}`, fieldText(t.fields))),
  ].join('\n');
  return { data: { core, types }, text };
}

function entitiesTopic(info: GameInfo | null): Topic {
  const core = Object.entries(CORE_ENTITY_TYPES).map(([name, schema]) => ({
    name,
    module: 'core',
    props: fieldsOf(schema),
  }));
  const mod = owners(info, 'entityTypes').map(([name, module, schema]) => ({ name, module, props: fieldsOf(schema) }));
  const all = [...core, ...mod];
  const text = [
    'Placed entities live in content/maps/<map>/entities.json as',
    '{ "id", "type", "x", "y", "floor"?, "props"? }. Place them with',
    '`flagstone map place <map> <type> <x> <y> --props <json>` or a map script.\n',
    ...all.map((e) => section(`${e.name} (${e.module})`, fieldText(e.props))),
  ].join('\n');
  return { data: { types: all }, text };
}

function moduleSummary(def: ModuleDef): Record<string, unknown> {
  return {
    id: def.id,
    version: def.version,
    dependsOn: def.dependsOn,
    optionalDependsOn: def.optionalDependsOn,
    contentTypes: Object.keys(def.contentTypes ?? {}),
    entityTypes: Object.keys(def.entityTypes ?? {}),
    intents: Object.values(def.intents ?? {}).map((i) => i.name),
    events: Object.values(def.events ?? {}).map((e) => e.name),
    components: Object.values(def.components ?? {}).map((c) => c.id),
  };
}

function modulesTopic(info: GameInfo | null): Topic {
  const enabled = (info?.modules ?? []).map(moduleSummary);
  const ids = new Set(enabled.map((m) => String(m.id)));
  const available = engineModules(info?.dir)
    .filter((m) => !ids.has(m.id))
    .map(({ id, package: name, description }) => ({ id, package: name, description }));
  const lines = (info?.modules ?? []).map((d) => {
    const deps = [
      d.dependsOn.length > 0 ? `needs ${d.dependsOn.join(', ')}` : '',
      d.optionalDependsOn.length > 0 ? `works with ${d.optionalDependsOn.join(', ')}` : '',
    ].filter((x) => x !== '');
    return `  ${d.id} ${d.version}${deps.length > 0 ? ` (${deps.join('; ')})` : ''}`;
  });
  const text = [
    section('Enabled modules', info === null ? '  (no game here)' : lines.length === 0 ? '  (none)' : lines.join('\n')),
    section(
      'Other modules in this engine',
      available.length === 0
        ? '  (none)'
        : available.map((m) => `  ${m.id} (${m.package}): ${m.description}`).join('\n'),
    ),
    "Enable one: add its package to the game's package.json dependencies, import",
    'it in flagstone.config.ts (the npc module is the export npc of package',
    '@flagstone-engine/npc) and list it in modules as [npc, { ...config }].',
    '`flagstone docs module <id>` shows its config.',
  ].join('\n');
  return { data: { enabled, available }, text };
}

/** The README of a module: in the game's modules/ folder, or the engine's. */
function readme(id: string, info: GameInfo | null): string | undefined {
  const places = [
    ...(info === null ? [] : [join(info.dir, 'modules', id, 'README.md')]),
    join(engineModuleDir(id, info), 'README.md'),
  ];
  const found = places.find((p) => existsSync(p));
  return found === undefined ? undefined : readFileSync(found, 'utf8');
}

/** The block `{ ... }` starting at the first `{` at or after `from`, or undefined. */
function block(text: string, from: number): string | undefined {
  const open = text.indexOf('{', from);
  if (open < 0) return undefined;
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === '{') depth++;
    else if (text[i] === '}' && --depth === 0) return text.slice(from, i + 1);
  }
  return undefined;
}

/**
 * The module's server API as declared for `ctx.use('<id>')`: the interface
 * its shared declarations register in `ModuleApis`, copied from the type
 * declarations (engine modules) or the source (game-local modules), so it
 * shows exact parameter and return types.
 */
export function apiText(id: string, info: GameInfo | null): string | undefined {
  const places = [
    ...(info === null ? [] : [join(info.dir, 'modules', id, 'shared.ts')]),
    join(engineModuleDir(id, info), 'dist', 'shared.d.ts'),
  ];
  const file = places.find((p) => existsSync(p));
  if (file === undefined) return undefined;
  const text = readFileSync(file, 'utf8');
  const apis = /interface\s+ModuleApis\s*\{([^}]*)\}/.exec(text)?.[1] ?? '';
  const key = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const name = new RegExp(`['"]?${key}['"]?\\s*:\\s*([A-Za-z0-9_]+)`).exec(apis)?.[1];
  if (name === undefined) return undefined;
  const start = new RegExp(`(?:/\\*\\*(?:(?!\\*/)[\\s\\S])*\\*/\\s*)?export\\s+interface\\s+${name}\\b`).exec(text);
  if (start === null) return undefined;
  return block(text, start.index)?.replace(/^ {4}/gm, '  ');
}

function moduleTopic(id: string, info: GameInfo | null): Topic | undefined {
  const def = info?.modules.find((m) => m.id === id);
  const text = readme(id, info);
  const api = apiText(id, info);
  if (def === undefined) {
    if (text === undefined) return undefined;
    return {
      data: { id, enabled: false, readme: text },
      text: `Module '${id}' is not enabled in this game, so only its README follows.\n\n${text}`,
    };
  }
  const config = def.configSchema === undefined ? [] : fieldsOf(def.configSchema);
  const contentTypes = Object.entries(def.contentTypes ?? {}).map(([name, s]) => ({ name, fields: fieldsOf(s) }));
  const entityTypes = Object.entries(def.entityTypes ?? {}).map(([name, s]) => ({ name, props: fieldsOf(s) }));
  const intents = Object.values(def.intents ?? {}).map((i) => ({
    name: i.name,
    payload: typeName(json(i.schema)),
    fields: fieldsOf(i.schema),
  }));
  const events = Object.values(def.events ?? {}).map((e) => ({
    name: e.name,
    broadcast: e.broadcast,
    fields: fieldsOf(e.schema),
  }));
  const components = Object.values(def.components ?? {}).map((c) => ({ id: c.id, persist: c.persist, sync: c.sync }));
  const props = (record: Readonly<Record<string, z.ZodType>> | undefined) =>
    Object.entries(record ?? {}).map(([key, schema]) => ({ key, type: typeName(json(schema)) }));
  const mapProperties = props(def.mapProperties);
  const tileProperties = props(def.tileProperties);
  const propText = (list: readonly { key: string; type: string }[]) =>
    list.map((p) => `  ${p.key}: ${p.type}`).join('\n');
  const deps = [
    def.dependsOn.length > 0 ? `Needs: ${def.dependsOn.join(', ')}.` : '',
    def.optionalDependsOn.length > 0 ? `Works with: ${def.optionalDependsOn.join(', ')}.` : '',
  ].filter((x) => x !== '');
  const parts = [
    `Module ${def.id} ${def.version}${deps.length > 0 ? `\n${deps.join(' ')}` : ''}\n`,
    section('Config', fieldText(config)),
    ...contentTypes.map((t) => section(`Content type ${t.name}: content/${t.name}/<name>.json`, fieldText(t.fields))),
    ...entityTypes.map((t) => section(`Entity type ${t.name} (props)`, fieldText(t.props))),
    mapProperties.length === 0 ? '' : section('Map properties (map.json `properties`)', propText(mapProperties)),
    tileProperties.length === 0
      ? ''
      : section("Tile properties (a tileset tile's `properties`)", propText(tileProperties)),
    section(
      'Intents (what players, bots and scripts may ask for)',
      intents.length === 0
        ? '  (none)'
        : intents
            .map((i) => `  ${i.name}${i.fields.length > 0 ? `\n${fieldText(i.fields, '      ')}` : ''}`)
            .join('\n'),
    ),
    section(
      'Events',
      events.length === 0
        ? '  (none)'
        : events.map((e) => `  ${e.name}${e.broadcast ? ' (sent to clients)' : ''}`).join('\n'),
    ),
    section(
      'Components',
      components.length === 0
        ? '  (none)'
        : components.map((c) => `  ${c.id} (sync ${c.sync}${c.persist ? ', saved' : ''})`).join('\n'),
    ),
    api === undefined ? '' : section(`Server API: ctx.use('${def.id}')`, api),
    text === undefined ? '' : `README\n======\n\n${text}`,
  ];
  return {
    data: {
      ...moduleSummary(def),
      enabled: true,
      config,
      contentTypes,
      entityTypes,
      intents,
      events,
      components,
      mapProperties,
      tileProperties,
      api: api ?? null,
      readme: text ?? null,
    },
    text: parts.join('\n'),
  };
}

function cliTopic(usages: Readonly<Record<string, string>>): Topic {
  return {
    data: { commands: usages },
    text: Object.entries(usages)
      .map(([name, usage]) => section(`flagstone ${name}`, usage.trim()))
      .join('\n'),
  };
}

function errorsTopic(filter: string | undefined): Topic | undefined {
  const all = Object.entries(PROBLEM_CODES);
  let list = all;
  if (filter !== undefined) {
    const one = codeInfo(filter.toUpperCase());
    if (one !== undefined) list = [[filter.toUpperCase(), one]];
    else if (Object.hasOwn(PROBLEM_AREAS, filter)) list = all.filter(([, i]) => i.area === filter);
    else return undefined;
  }
  const byArea = new Map<ProblemArea, string[]>();
  for (const [code, i] of list) {
    const lines = byArea.get(i.area) ?? [];
    lines.push(`  ${code} ${i.title}\n      ${i.explanation}\n      Fix: ${i.fix}`);
    byArea.set(i.area, lines);
  }
  const text = [...byArea]
    .map(([area, lines]) => section(`${area}: ${PROBLEM_AREAS[area]}`, lines.join('\n')))
    .join('\n');
  return { data: { codes: Object.fromEntries(list) }, text };
}

function indexTopic(info: GameInfo | null): Topic {
  const game =
    info === null
      ? 'No game config here: pass --dir <game> for its modules.'
      : `Game ${info.id ?? '(no id)'} in ${info.dir}; modules: ${info.modules.map((m) => m.id).join(', ') || '(none)'}.`;
  return { data: { game: info === null ? null : { dir: info.dir, id: info.id } }, text: `${game}\n\n${DOCS_USAGE}` };
}

/** `flagstone docs`, given every command's usage text. */
export function docsCommand(usages: Readonly<Record<string, string>>) {
  return async (args: readonly string[], io: Io): Promise<number> => {
    const p = parse(args, { dir: { type: 'string' } }, DOCS_USAGE);
    const asJson = p.values['json'] === true;
    const [topic, arg, extra] = p.positionals;
    if (extra !== undefined) throw new UsageError(`Unexpected '${extra}'.`, DOCS_USAGE);
    const read = await readGameInfo(str(p.values['dir']) ?? '.');
    if (read !== null && 'problems' in read)
      return reportFailure(io, asJson, {
        code: 'TWC030',
        message: `The game config could not be read:\n${read.problems.map(formatProblem).join('\n')}`,
        fix: 'Fix the config (`flagstone validate` shows the problem), or pass another folder with --dir.',
      });
    const info = read;
    let result: Topic | undefined;
    if (topic === undefined) result = indexTopic(info);
    else if (topic === 'config') result = configTopic(info);
    else if (topic === 'content') result = contentTopic(info);
    else if (topic === 'entities') result = entitiesTopic(info);
    else if (topic === 'modules') result = modulesTopic(info);
    else if (topic === 'cli') result = cliTopic(usages);
    else if (topic === 'errors') {
      result = errorsTopic(arg);
      if (result === undefined)
        return reportFailure(io, asJson, {
          code: 'TWC032',
          message: `'${arg ?? ''}' is neither a problem code nor an area.`,
          fix: `Use a code such as TW1004, or an area: ${Object.keys(PROBLEM_AREAS).join(', ')}.`,
        });
    } else if (topic === 'module') {
      if (arg === undefined) throw new UsageError('Missing <id>: flagstone docs module <id>.', DOCS_USAGE);
      result = moduleTopic(arg, info);
      if (result === undefined)
        return reportFailure(io, asJson, {
          code: 'TWC032',
          message: `No module '${arg}' in this game or this engine.`,
          fix: `Use one of: ${[...new Set([...(info?.modules.map((m) => m.id) ?? []), ...engineModules(info?.dir).map((m) => m.id)])].join(', ')}.`,
        });
    } else
      return reportFailure(io, asJson, {
        code: 'TWC032',
        message: `Unknown docs topic '${topic}'.`,
        fix: 'Use one of: config, content, entities, modules, module <id>, cli, errors.',
      });
    if (arg !== undefined && topic !== 'module' && topic !== 'errors')
      throw new UsageError(`Unexpected '${arg}'.`, DOCS_USAGE);
    return reportOk(io, asJson, { topic: topic ?? null, ...result.data }, result.text);
  };
}
