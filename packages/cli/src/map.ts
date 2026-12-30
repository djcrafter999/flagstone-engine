import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  analyzeMap,
  CHUNK_SIZE,
  DEFAULT_LAYERS,
  firstGids,
  type LayerPass,
  LayerPassSchema,
  MapBuildError,
  MapBuilder,
  type MapDef,
  mapAscii,
  mapEntryPoints,
  type Problem,
  type Project,
  validateProject,
} from '@flagstone-engine/schema';
import { gameValidateOptions, openProject, writeProjectFiles } from '@flagstone-engine/server';
import { PNG } from 'pngjs';
import { int, ints, type OptionSpec, type ParsedArgs, parse, positional, str, UsageError } from './args.ts';
import { drawEffects } from './effects-render.ts';
import { type Io, reportFailure, reportOk, reportProblems } from './output.ts';
import { renderMapImage } from './render.ts';

/** What `flagstone map --help` prints. */
export const MAP_USAGE = `Usage: flagstone map <subcommand> [options]

Every subcommand takes --dir <game folder> (default .) and --json.
Tiles are a global tile ID (0 = empty) or <tileset>/<index>, e.g. terrain/4.
Editing subcommands take --floor <n> and --layer <id> (default: the map's
first floor and layer) and --dry-run (change nothing on disk).

  new <name> --size <W>x<H> [--tilesets a,b] [--floors 0,1]
             [--layers ground,objects:sorted,roof:overhead] [--fill <tile>]
  fill <map> <tile> [--at x,y]      whole layer, or flood fill from x,y
  rect <map> <x> <y> <w> <h> <tile> [--outline]
  line <map> <x1> <y1> <x2> <y2> <tile>
  stamp <map> <prefab> <x> <y>       paste content/prefabs/<prefab>.prefab.json
  place <map> <type> <x> <y> [--id <id>] [--props <json>]
  remove <map> <entity-id>
  script <file.ts>                   run a script: export default (b: MapBuilder) => void
  ascii <map> [--layer <id>] [--region x,y,w,h]   text view (default: collision)
  render <map> --out <file.png> [--scale n] [--no-roofs] [--no-entities]
         [--effects all|<module,...> [--time HH:MM] [--weather <id>] [--ms n]]
                                     effects as a client draws them, after
                                     --ms of server time (default 5000)
  check [map] [--strict]             reachability, blocked entities, bad links
  info <map>                         size, floors, layers, tilesets, entities
`;

const COMMON: OptionSpec = {
  dir: { type: 'string' },
  floor: { type: 'string' },
  layer: { type: 'string' },
  'dry-run': { type: 'boolean' },
};

const EXTRA: Readonly<Record<string, OptionSpec>> = {
  new: {
    size: { type: 'string' },
    tilesets: { type: 'string' },
    floors: { type: 'string' },
    layers: { type: 'string' },
    fill: { type: 'string' },
  },
  fill: { at: { type: 'string' } },
  rect: { outline: { type: 'boolean' } },
  line: {},
  stamp: {},
  place: { id: { type: 'string' }, props: { type: 'string' } },
  remove: {},
  script: {},
  ascii: { region: { type: 'string' } },
  render: {
    out: { type: 'string' },
    scale: { type: 'string' },
    'no-roofs': { type: 'boolean' },
    'no-entities': { type: 'boolean' },
    effects: { type: 'string' },
    time: { type: 'string' },
    weather: { type: 'string' },
    ms: { type: 'string' },
  },
  check: { strict: { type: 'boolean' } },
  info: {},
};

interface Ctx {
  readonly io: Io;
  readonly json: boolean;
  readonly dir: string;
  readonly args: ParsedArgs;
}

function where(args: ParsedArgs): { floor?: number; layer?: string } {
  const floor = args.values.floor === undefined ? undefined : int('--floor', args.values.floor, MAP_USAGE);
  const layer = str(args.values.layer);
  return { ...(floor === undefined ? {} : { floor }), ...(layer === undefined ? {} : { layer }) };
}

function tileRef(value: string): number | string {
  return /^\d+$/.test(value) ? Number(value) : value;
}

async function load(ctx: Ctx): Promise<Project | number> {
  const opened = await openProject(ctx.dir);
  if (opened.project === null) return reportProblems(ctx.io, ctx.json, opened.problems);
  return opened.project;
}

function findMap(project: Project, name: string): MapDef {
  return new MapBuilder(project).map(name).def;
}

/** Runs an edit against the project and writes the touched files (unless --dry-run). */
async function edit(ctx: Ctx, change: (b: MapBuilder) => string | Promise<string>): Promise<number> {
  const project = await load(ctx);
  if (typeof project === 'number') return project;
  // Module entity types (npc_spawner...) are placeable when their module is enabled.
  const builder = new MapBuilder(project, { entityTypes: gameValidateOptions(project).entityTypes });
  const summary = await change(builder);
  const touched = [...builder.touched].sort();
  const dryRun = ctx.args.values['dry-run'] === true;
  const files = dryRun ? { written: touched, deleted: [] } : writeProjectFiles(ctx.dir, project, touched);
  const errors = validateProject(project, gameValidateOptions(project)).filter((p) => p.severity === 'error');
  const verb = dryRun ? 'Would write' : 'Wrote';
  const text = [
    summary,
    `${verb} ${files.written.length} file(s)${files.deleted.length > 0 ? `, deleted ${files.deleted.length}` : ''}.`,
    ...files.written.map((f) => `  ${f}`),
    errors.length > 0 ? `${errors.length} validation error(s) remain; run \`flagstone validate\`.` : '',
  ]
    .filter((l) => l !== '')
    .join('\n');
  return reportOk(
    ctx.io,
    ctx.json,
    { summary, dryRun, written: files.written, deleted: files.deleted, validationErrors: errors.length },
    text,
  );
}

function newMap(ctx: Ctx): Promise<number> {
  const { args } = ctx;
  const name = positional(args, 0, 'name', MAP_USAGE);
  const size = /^(\d+)x(\d+)$/.exec(str(args.values.size) ?? '');
  if (size === null) throw new UsageError('--size must look like 40x30.', 'For example: --size 40x30');
  const floors = str(args.values.floors)
    ?.split(',')
    .map((f) => int('--floors', f.trim(), MAP_USAGE));
  const layers = str(args.values.layers)
    ?.split(',')
    .map((l) => {
      const [id = '', pass = 'ground'] = l.trim().split(':');
      const parsed = LayerPassSchema.safeParse(pass);
      if (!parsed.success)
        throw new UsageError(
          `Layer pass '${pass}' is not one of ground, sorted, overhead.`,
          'For example: --layers ground,objects:sorted,roof:overhead',
        );
      return { id, pass: parsed.data satisfies LayerPass };
    });
  return edit(ctx, (b) => {
    const prefix = (t: string): string => (t.includes(':') ? t : `${b.project.config.id}:${t}`);
    const tilesets =
      str(args.values.tilesets)
        ?.split(',')
        .map((t) => prefix(t.trim())) ?? [...b.project.tilesets.keys()].sort();
    const m = b.newMap(name, {
      width: Number(size[1]),
      height: Number(size[2]),
      tilesets,
      ...(floors === undefined ? {} : { floors }),
      layers: layers ?? DEFAULT_LAYERS,
    });
    const fill = str(args.values.fill);
    if (fill !== undefined) for (const floor of m.def.meta.floors) m.fill(tileRef(fill), { floor });
    return `Created map ${m.id} (${m.width}x${m.height}).`;
  });
}

function fill(ctx: Ctx): Promise<number> {
  const map = positional(ctx.args, 0, 'map', MAP_USAGE);
  const tile = tileRef(positional(ctx.args, 1, 'tile', MAP_USAGE));
  const at = str(ctx.args.values.at);
  const point = at === undefined ? undefined : ints('--at', at, 2, MAP_USAGE);
  return edit(ctx, (b) => {
    const m = b.map(map);
    if (point === undefined) m.fill(tile, where(ctx.args));
    else m.floodFill(point[0] ?? 0, point[1] ?? 0, tile, where(ctx.args));
    return point === undefined ? `Filled ${m.id}.` : `Flood-filled ${m.id} from (${point[0]}, ${point[1]}).`;
  });
}

function rect(ctx: Ctx): Promise<number> {
  const a = ctx.args;
  const map = positional(a, 0, 'map', MAP_USAGE);
  const [x = 0, y = 0, w = 0, h = 0] = ['x', 'y', 'w', 'h'].map((n, i) =>
    int(n, positional(a, i + 1, n, MAP_USAGE), MAP_USAGE),
  );
  const tile = tileRef(positional(a, 5, 'tile', MAP_USAGE));
  return edit(ctx, (b) => {
    const m = b.map(map).rect(x, y, w, h, tile, { ...where(a), outline: a.values.outline === true });
    return `Drew a ${w}x${h} rectangle on ${m.id}.`;
  });
}

function line(ctx: Ctx): Promise<number> {
  const a = ctx.args;
  const map = positional(a, 0, 'map', MAP_USAGE);
  const names = ['x1', 'y1', 'x2', 'y2'];
  const [x1 = 0, y1 = 0, x2 = 0, y2 = 0] = names.map((n, i) => int(n, positional(a, i + 1, n, MAP_USAGE), MAP_USAGE));
  const tile = tileRef(positional(a, 5, 'tile', MAP_USAGE));
  return edit(ctx, (b) => {
    const m = b.map(map).line(x1, y1, x2, y2, tile, where(a));
    return `Drew a line on ${m.id}.`;
  });
}

function stamp(ctx: Ctx): Promise<number> {
  const a = ctx.args;
  const map = positional(a, 0, 'map', MAP_USAGE);
  const prefab = positional(a, 1, 'prefab', MAP_USAGE);
  const x = int('x', positional(a, 2, 'x', MAP_USAGE), MAP_USAGE);
  const y = int('y', positional(a, 3, 'y', MAP_USAGE), MAP_USAGE);
  const { floor } = where(a);
  return edit(ctx, (b) => {
    const m = b.map(map).stamp(prefab, x, y, floor === undefined ? {} : { floor });
    return `Stamped ${prefab} on ${m.id} at (${x}, ${y}).`;
  });
}

function place(ctx: Ctx): Promise<number> {
  const a = ctx.args;
  const map = positional(a, 0, 'map', MAP_USAGE);
  const type = positional(a, 1, 'type', MAP_USAGE);
  const x = int('x', positional(a, 2, 'x', MAP_USAGE), MAP_USAGE);
  const y = int('y', positional(a, 3, 'y', MAP_USAGE), MAP_USAGE);
  const propsText = str(a.values.props);
  let props: Record<string, unknown> = {};
  if (propsText !== undefined) {
    let value: unknown;
    try {
      value = JSON.parse(propsText);
    } catch {
      throw new UsageError('--props must be a JSON object.', `For example: --props '{"to":{"floor":1}}'`);
    }
    if (typeof value !== 'object' || value === null || Array.isArray(value))
      throw new UsageError('--props must be a JSON object.', `For example: --props '{"to":{"floor":1}}'`);
    props = Object.fromEntries(Object.entries(value));
  }
  const { floor } = where(a);
  return edit(ctx, (b) => {
    const m = b.map(map);
    let id = str(a.values.id);
    if (id === undefined) {
      const taken = new Set(m.def.entities.map((e) => e.id));
      let n = 1;
      while (taken.has(`${type}_${n}`)) n++;
      id = `${type}_${n}`;
    }
    m.place({ id, type, x, y, props, ...(floor === undefined ? {} : { floor }) });
    return `Placed ${type} '${id}' on ${m.id} at (${x}, ${y}).`;
  });
}

function remove(ctx: Ctx): Promise<number> {
  const map = positional(ctx.args, 0, 'map', MAP_USAGE);
  const id = positional(ctx.args, 1, 'entity-id', MAP_USAGE);
  return edit(ctx, (b) => {
    const m = b.map(map).removeEntity(id);
    return `Removed '${id}' from ${m.id}.`;
  });
}

let scriptLoads = 0;

function script(ctx: Ctx): Promise<number> {
  const file = resolve(positional(ctx.args, 0, 'file.ts', MAP_USAGE));
  return edit(ctx, async (b) => {
    scriptLoads += 1;
    let mod: unknown;
    try {
      mod = await import(`${pathToFileURL(file).href}?load=${Date.now()}-${scriptLoads}`);
    } catch (error) {
      throw new UsageError(
        `The script ${file} failed to load: ${error instanceof Error ? error.message : String(error)}`,
        'Fix the error in the script. It needs `export default (b: MapBuilder) => { ... }`.',
      );
    }
    const run = typeof mod === 'object' && mod !== null && 'default' in mod ? mod.default : undefined;
    if (typeof run !== 'function')
      throw new UsageError(
        `The script ${file} has no default export function.`,
        "Add `export default (b: MapBuilder) => { b.map('town').fill('terrain/0'); }`.",
      );
    const result: unknown = await run(b);
    return typeof result === 'string' ? result : `Ran ${file}.`;
  });
}

async function ascii(ctx: Ctx): Promise<number> {
  const project = await load(ctx);
  if (typeof project === 'number') return project;
  const map = findMap(project, positional(ctx.args, 0, 'map', MAP_USAGE));
  const region = str(ctx.args.values.region);
  const r = region === undefined ? undefined : ints('--region', region, 4, MAP_USAGE);
  const view = mapAscii(project, map, {
    ...where(ctx.args),
    ...(r === undefined ? {} : { region: { x: r[0] ?? 0, y: r[1] ?? 0, w: r[2] ?? 0, h: r[3] ?? 0 } }),
  });
  const legend = Object.entries(view.legend)
    .map(([ch, meaning]) => `'${ch}' ${meaning}`)
    .join(', ');
  return reportOk(ctx.io, ctx.json, { map: map.id, ...view }, `${view.rows.join('\n')}\n${legend}`);
}

async function render(ctx: Ctx): Promise<number> {
  const opened = await openProject(ctx.dir);
  if (opened.project === null) return reportProblems(ctx.io, ctx.json, opened.problems);
  const { project, scripts } = opened;
  const map = findMap(project, positional(ctx.args, 0, 'map', MAP_USAGE));
  const out = str(ctx.args.values.out);
  if (out === undefined) throw new UsageError('Missing --out <file.png>.', 'For example: --out town.png');
  const scale = int('--scale', ctx.args.values.scale, MAP_USAGE, 1);
  if (scale < 1 || scale > 8) throw new UsageError('--scale must be from 1 to 8.', 'For example: --scale 2');
  const { floor } = where(ctx.args);
  const effects = str(ctx.args.values.effects);
  const time = str(ctx.args.values.time);
  const weather = str(ctx.args.values.weather);
  if (effects === undefined && (time !== undefined || weather !== undefined || ctx.args.values.ms !== undefined))
    throw new UsageError('--time, --weather and --ms go with --effects.', 'For example: --effects all --time 21:00');
  const ms = int('--ms', ctx.args.values.ms, MAP_USAGE, 5000);
  const drawFloor = floor ?? map.meta.floors[0] ?? 0;
  let image: PNG;
  try {
    image = renderMapImage(ctx.dir, project, map, {
      floor: drawFloor,
      scale,
      roofs: ctx.args.values['no-roofs'] !== true,
      entities: ctx.args.values['no-entities'] !== true,
    });
  } catch (error) {
    return reportFailure(ctx.io, ctx.json, {
      code: 'TWC006',
      message: `Could not render ${map.id}: ${error instanceof Error ? error.message : String(error)}`,
      fix: 'Check that every tileset image of the map is a readable PNG (`flagstone validate`).',
    });
  }
  let modules: string[] = [];
  if (effects !== undefined) {
    try {
      modules = await drawEffects(ctx.dir, project, scripts, map, image, {
        only: effects === 'all' ? [] : effects.split(',').map((m) => m.trim()),
        commands: [
          ...(time === undefined ? [] : [`lighting:time ${time}`]),
          ...(weather === undefined ? [] : [`weather:set ${weather} ${map.id}`]),
        ],
        ms,
        floor: drawFloor,
        scale,
      });
    } catch (error) {
      return reportFailure(ctx.io, ctx.json, {
        code: 'TWC041',
        message: `Could not draw effects on ${map.id}: ${error instanceof Error ? error.message : String(error)}`,
        fix: 'Check the game runs (`flagstone validate`), the lighting and weather modules are enabled for --time and --weather, and the weather ID exists.',
      });
    }
  }
  const png = PNG.sync.write(image, { colorType: 6 });
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, png);
  return reportOk(
    ctx.io,
    ctx.json,
    { map: map.id, out: resolve(out), bytes: png.length, ...(effects === undefined ? {} : { effects: modules }) },
    `Wrote ${out}.`,
  );
}

async function check(ctx: Ctx): Promise<number> {
  const opened = await openProject(ctx.dir);
  const name = ctx.args.positionals[0];
  if (opened.project === null) return reportProblems(ctx.io, ctx.json, opened.problems);
  const project = opened.project;
  const maps = name === undefined ? [...project.maps.values()] : [findMap(project, name)];
  const files = new Set(maps.map((m) => m.dir));
  const inMaps = (p: Problem): boolean => p.file === undefined || [...files].some((d) => p.file?.startsWith(`${d}/`));
  const problems = [
    ...opened.problems.filter((p) => name === undefined || inMaps(p)),
    ...maps.flatMap((m) => analyzeMap(project, m)),
  ];
  const strict = ctx.args.values.strict === true;
  const code = reportProblems(ctx.io, ctx.json, problems, { maps: maps.map((m) => m.id) });
  return strict && problems.length > 0 ? 1 : code;
}

async function info(ctx: Ctx): Promise<number> {
  const project = await load(ctx);
  if (typeof project === 'number') return project;
  const map = findMap(project, positional(ctx.args, 0, 'map', MAP_USAGE));
  const { meta } = map;
  const first = firstGids(project, meta.tilesets);
  const tilesets = meta.tilesets.map((id, i) => ({
    id,
    firstGid: first[i] ?? 0,
    count: project.tilesets.get(id)?.count ?? 0,
  }));
  const result = {
    map: map.id,
    width: meta.width,
    height: meta.height,
    floors: meta.floors,
    layers: meta.layers,
    tilesets,
    chunkSize: CHUNK_SIZE,
    chunkFiles: map.chunks.size,
    entities: map.entities.map((e) => ({ id: e.id, type: e.type, x: e.x, y: e.y, floor: e.floor })),
    entryPoints: mapEntryPoints(project, map),
  };
  const text = [
    `${map.id}: ${meta.width}x${meta.height}, floors ${meta.floors.join(', ')}`,
    `layers: ${meta.layers.map((l) => `${l.id} (${l.pass})`).join(', ')}`,
    `tilesets: ${tilesets.map((t) => `${t.id} gids ${t.firstGid}-${t.firstGid + t.count - 1}`).join(', ')}`,
    `chunk files: ${map.chunks.size}`,
    `entities:${map.entities.length === 0 ? ' none' : ''}`,
    ...map.entities.map((e) => `  ${e.id} ${e.type} (${e.x}, ${e.y}) floor ${e.floor}`),
  ].join('\n');
  return reportOk(ctx.io, ctx.json, result, text);
}

const SUBCOMMANDS: Readonly<Record<string, (ctx: Ctx) => Promise<number>>> = {
  new: newMap,
  fill,
  rect,
  line,
  stamp,
  place,
  remove,
  script,
  ascii,
  render,
  check,
  info,
};

/** `flagstone map <subcommand>`. Throws UsageError for command-line mistakes; returns 1 for content problems. */
export async function mapCommand(argv: readonly string[], io: Io): Promise<number> {
  const json = argv.includes('--json');
  const [sub, ...rest] = argv;
  if (sub === undefined || sub === '--help' || sub === 'help') {
    io.out(MAP_USAGE);
    return sub === undefined ? 1 : 0;
  }
  if (rest.includes('--help') || rest.includes('-h')) {
    // One usage text covers every subcommand.
    io.out(MAP_USAGE);
    return 0;
  }
  const run = SUBCOMMANDS[sub];
  const extra = EXTRA[sub];
  if (run === undefined || extra === undefined)
    throw new UsageError(`Unknown map subcommand '${sub}'.`, `Use one of: ${Object.keys(SUBCOMMANDS).join(', ')}.`);
  const args = parse(rest, { ...COMMON, ...extra }, MAP_USAGE);
  const ctx: Ctx = { io, json, dir: resolve(str(args.values.dir) ?? '.'), args };
  try {
    return await run(ctx);
  } catch (error) {
    if (error instanceof MapBuildError) return reportProblems(io, json, error.problems);
    throw error;
  }
}
