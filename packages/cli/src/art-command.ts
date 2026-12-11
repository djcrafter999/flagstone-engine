import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { formatProblem, type Problem, toJson } from '@flagstone-engine/schema';
import { openProject, readProjectSource } from '@flagstone-engine/server';
import { int, ints, parse, positional, str, UsageError } from './args.ts';
import {
  type CellRegion,
  cellEmpty,
  contactSheet,
  type Grid,
  gridFor,
  guessGrids,
  type Image,
  palette,
  readPng,
  writePng,
} from './art.ts';
import { type Io, reportFailure, reportOk, reportProblems } from './output.ts';

export const ART_USAGE = `Usage: flagstone art <inspect|tileset|sprite> <png> [options] [--dir <game>] [--json]

  art inspect <png>          size, colours, the likely tile grid, and a contact
                             sheet: the image enlarged with every cell numbered
          --tile-size <n>    cell size to use (default: the game's tileSize, else a guess)
          --frame <W>x<H>    non-square cells, e.g. for character sheets
          --out <file>       where the contact sheet goes (default
                             <game>/data/art/<name>.contact.png)
          --region <c,r,w,h> draw only w x h cells from column c, row r, larger
                             (for big sheets of small tiles; numbers stay the same)

  art tileset <png> --name <n>
                             copy the image to content/tilesets/<n>.png and write
                             <n>.tileset.json: columns, count (up to the last
                             non-empty cell), margin and spacing found for the
                             game's tileSize
          --blocking <list>  tiles that block movement, e.g. 4,5,8-11
          --opaque <list>    tiles that also block sight (implies blocking)
          --animate <spec>   animated tiles: frames[@ms] per animation, ';'
                             between them, e.g. '95,99@600;12-15@200'; the
                             first frame is the tile maps use (default 300 ms)

  art sprite <png...> --name <n> --frame <W>x<H>
                             copy the image to content/sprites/<n>.png and write
                             <n>.sprite.json. Default animations: one row gives
                             idle (frame 0) and walk (the row); four rows are
                             read as south, west, east, north (idle_<dir> is
                             the row's first frame, walk_<dir> the row)
          --anims <spec>     animations instead, e.g. 'idle=0;walk=1-3@120;attack=4,5@80'
                             (frames, then @ms; default 1000 ms for one frame, else 150)
          --directions <rows>  which way each row faces when rows are not
                             south, west, east, north: e.g. south+east,west,north,-
                             (+ joins two, - skips a row); adds <anim>_<dir> animations
          --ms <n>           frame time of the default animations (default 150)
          --anchor <x,y>     the point of the frame that stands on the tile, as
                             fractions (default 0.5,1: bottom centre); e.g. 0.5,0.6
                             for a small figure drawn mid-frame
                             Several PNGs (one per animation, e.g. Idle.png Walk.png)
                             are joined top to bottom into one sheet; each becomes
                             an animation named after its file (its first row),
                             and the output lists where each sheet's frames start.

  tileset and sprite also take --force (replace files) and --dry-run, and
  check the game afterwards, putting everything back if it has errors.
`;

class ArtError extends Error {
  readonly code: string;
  readonly fix: string;
  constructor(code: string, message: string, fix: string) {
    super(message);
    this.code = code;
    this.fix = fix;
  }
}

function load(file: string): Image {
  if (!existsSync(file))
    throw new ArtError('TWA003', `${file} does not exist.`, 'Check the path (relative to the current folder).');
  try {
    return readPng(readFileSync(file));
  } catch (error) {
    throw new ArtError(
      'TWA003',
      `${file} is not a readable PNG: ${error instanceof Error ? error.message : String(error)}`,
      'Convert the image to PNG (RGBA or indexed) and try again.',
    );
  }
}

/** `32x48` -> [32, 48]. */
function frameSize(value: string): [number, number] {
  const m = /^(\d+)x(\d+)$/.exec(value);
  if (m === null || Number(m[1]) < 1 || Number(m[2]) < 1)
    throw new UsageError(`--frame must look like 32x48, not '${value}'.`, ART_USAGE);
  return [Number(m[1]), Number(m[2])];
}

/** `0,2,4-6` -> [0, 2, 4, 5, 6]. */
export function indexList(name: string, value: string): number[] {
  const out: number[] = [];
  for (const part of value.split(',')) {
    const m = /^\s*(\d+)(?:-(\d+))?\s*$/.exec(part);
    if (m === null)
      throw new ArtError('TWA005', `${name} has '${part}', which is not a number or range.`, 'Write e.g. 0,2,4-6.');
    const a = Number(m[1]);
    const b = m[2] === undefined ? a : Number(m[2]);
    if (b < a) throw new ArtError('TWA005', `${name} has the backwards range '${part}'.`, `Write ${b}-${a}.`);
    for (let i = a; i <= b; i++) out.push(i);
  }
  return out;
}

const gridText = (g: Grid): string =>
  `${g.columns} x ${g.rows} cells of ${g.tileWidth}x${g.tileHeight}` +
  (g.margin + g.spacing > 0 ? ` (margin ${g.margin}, spacing ${g.spacing})` : '');

/** The game's tileSize, or undefined outside a game. */
async function gameTileSize(dir: string): Promise<number | undefined> {
  if (!existsSync(join(dir, 'flagstone.config.ts'))) return undefined;
  const read = await readProjectSource(dir);
  if ('problems' in read) return undefined;
  const config: unknown = read.source.config;
  if (typeof config !== 'object' || config === null || !('tileSize' in config)) return undefined;
  return typeof config.tileSize === 'number' ? config.tileSize : undefined;
}

/** Every grid of this cell size that fits, tried with the usual margins and spacings. */
function fitting(img: Image, w: number, h: number): Grid | null {
  for (const [margin, spacing] of [
    [0, 0],
    [0, 1],
    [1, 1],
    [1, 2],
  ] as const) {
    const g = gridFor(img, w, h, margin, spacing);
    if (g !== null) return g;
  }
  return null;
}

function noFit(file: string, img: Image, w: number, h: number): ArtError {
  const guess = guessGrids(img)[0];
  return new ArtError(
    'TWA004',
    `${file} is ${img.width}x${img.height}, which does not divide into ${w}x${h} cells (margin and spacing 0-2 tried).`,
    guess === undefined
      ? 'Crop or pad the image to a whole number of cells.'
      : `It looks like ${gridText(guess.grid)}: use that size, or crop or pad the image (\`flagstone art inspect ${file}\` shows the grid).`,
  );
}

function emptyCells(img: Image, grid: Grid): number[] {
  const out: number[] = [];
  for (let i = 0; i < grid.columns * grid.rows; i++) if (cellEmpty(img, grid, i)) out.push(i);
  return out;
}

async function inspect(p: ReturnType<typeof parse>, dir: string, json: boolean, io: Io): Promise<number> {
  const file = positional(p, 1, 'png', ART_USAGE);
  const img = load(file);
  const frame = str(p.values['frame']);
  const sizeArg = p.values['tile-size'];
  const preferred = sizeArg === undefined ? await gameTileSize(dir) : int('--tile-size', sizeArg, ART_USAGE);
  let grid: Grid | undefined;
  let others: Grid[] = [];
  if (frame !== undefined) {
    const [w, h] = frameSize(frame);
    grid = fitting(img, w, h) ?? undefined;
    if (grid === undefined) throw noFit(file, img, w, h);
  } else {
    if (sizeArg !== undefined && preferred !== undefined && fitting(img, preferred, preferred) === null)
      throw noFit(file, img, preferred, preferred);
    const guesses = guessGrids(img, preferred);
    grid = guesses[0]?.grid;
    others = guesses.slice(1, 5).map((g) => g.grid);
  }
  const colours = palette(img, 12);
  const result: Record<string, unknown> = {
    file,
    width: img.width,
    height: img.height,
    alpha: colours.alpha,
    colours: colours.colours,
    palette: colours.top,
  };
  const lines = [
    `${file}: ${img.width}x${img.height}, ${colours.colours} colours${colours.alpha ? ', transparency' : ''}`,
    `Palette: ${colours.top.map((c) => c.hex).join(' ')}`,
  ];
  if (grid === undefined) {
    lines.push('No grid of 8-256 px cells fits this image exactly.');
    result['grid'] = null;
  } else {
    const empty = emptyCells(img, grid);
    const count = grid.columns * grid.rows;
    const used = count - empty.length;
    const lastUsed = Math.max(-1, ...Array.from({ length: count }, (_, i) => i).filter((i) => !empty.includes(i)));
    const out = resolve(
      str(p.values['out']) ??
        (existsSync(join(dir, 'flagstone.config.ts'))
          ? join(dir, 'data', 'art', `${basename(file, extname(file))}.contact.png`)
          : join(tmpdir(), 'flagstone-art', `${basename(file, extname(file))}.contact.png`)),
    );
    mkdirSync(dirname(out), { recursive: true });
    const regionArg = str(p.values['region']);
    let region: CellRegion | undefined;
    if (regionArg !== undefined) {
      const [col = 0, row = 0, columns = 0, rows = 0] = ints('--region', regionArg, 4, ART_USAGE);
      if (columns < 1 || rows < 1 || col < 0 || row < 0 || col + columns > grid.columns || row + rows > grid.rows)
        throw new UsageError(
          `--region ${regionArg} is outside the ${grid.columns} x ${grid.rows} cells.`,
          'Give column,row,columns,rows in cells, e.g. --region 0,0,16,8.',
        );
      region = { col, row, columns, rows };
    }
    writeFileSync(out, writePng(contactSheet(img, grid, region)));
    Object.assign(result, {
      grid,
      cells: count,
      usedCells: used,
      lastUsedCell: lastUsed,
      emptyCells: empty,
      otherGrids: others,
      contactSheet: out,
    });
    lines.push(
      `Grid: ${gridText(grid)}${preferred !== undefined && grid.tileWidth === preferred && frame === undefined ? ' (the tile size)' : ''}`,
      `Cells: ${count}, ${used} used, last used ${lastUsed}${empty.length > 0 ? `; empty: ${clip(compact(empty))}` : ''}`,
      ...(others.length > 0 ? [`Other grids that fit: ${others.map(gridText).join('; ')}`] : []),
      `Contact sheet (cells numbered): ${out}`,
    );
  }
  return reportOk(io, json, result, lines.join('\n'));
}

const clip = (text: string): string => (text.length > 120 ? `${text.slice(0, text.lastIndexOf(',', 120))},...` : text);

/** [1,2,3,7] -> '1-3,7'. */
export function compact(list: readonly number[]): string {
  const parts: string[] = [];
  for (let i = 0; i < list.length; ) {
    let j = i;
    while (j + 1 < list.length && list[j + 1] === (list[j] ?? 0) + 1) j++;
    parts.push(j === i ? String(list[i]) : `${list[i]}-${list[j]}`);
    i = j + 1;
  }
  return parts.join(',');
}

function nameOf(p: ReturnType<typeof parse>): string {
  const name = str(p.values['name']);
  if (name === undefined) throw new UsageError('Missing --name <name>.', ART_USAGE);
  if (!/^[a-z0-9_-]+$/.test(name))
    throw new UsageError(`'${name}' is not a valid name.`, 'Use lowercase letters, digits, _ or -.');
  return name;
}

interface Planned {
  /** Files to write, relative to the game folder. */
  readonly json: { file: string; value: unknown };
  /** The image: copied from a file, or written from bytes (sheets joined together). */
  readonly image: { from: string; file: string; bytes?: Uint8Array };
}

/** Writes the image and JSON, checks the game, and puts things back on errors. */
async function commit(
  dir: string,
  id: string,
  plan: Planned,
  p: ReturnType<typeof parse>,
  json: boolean,
  io: Io,
  extra: { readonly data: Record<string, unknown>; readonly text: string } = { data: {}, text: '' },
): Promise<number> {
  const fileText = toJson(plan.json.value);
  const text = `${extra.text}${fileText}`;
  const files = [plan.json.file, plan.image.file];
  const summary = { id, files, ...extra.data, value: plan.json.value };
  if (p.values['dry-run'] === true)
    return reportOk(io, json, { ...summary, written: false }, `${files.join('\n')}\n${text}`);
  const paths = files.map((f) => join(dir, f));
  const sameImage = plan.image.bytes === undefined && resolve(plan.image.from) === resolve(dir, plan.image.file);
  for (const [i, path] of paths.entries())
    if (existsSync(path) && p.values['force'] !== true && !(i === 1 && sameImage))
      throw new ArtError(
        'TWC035',
        `${files[i]} already exists.`,
        'Pick another --name, or pass --force to replace it.',
      );
  const old = paths.map((path) => (existsSync(path) ? readFileSync(path) : undefined));
  mkdirSync(dirname(paths[0] ?? dir), { recursive: true });
  if (plan.image.bytes !== undefined) writeFileSync(paths[1] ?? '', plan.image.bytes);
  else if (!sameImage) copyFileSync(plan.image.from, paths[1] ?? '');
  writeFileSync(paths[0] ?? '', fileText);
  const opened = await openProject(dir);
  const mine = opened.problems.filter((x: Problem) => x.file !== undefined && files.includes(x.file));
  const broken = opened.project === null || mine.some((x) => x.severity === 'error');
  if (broken) {
    paths.forEach((path, i) => {
      const before = old[i];
      if (before === undefined) rmSync(path, { force: true });
      else writeFileSync(path, before);
    });
    const problems = mine.length > 0 ? mine : opened.problems.filter((x) => x.severity === 'error');
    return reportProblems(io, json, problems, { ...summary, written: false });
  }
  return reportOk(
    io,
    json,
    { ...summary, written: true, problems: mine },
    `Created ${id}: ${files.join(', ')}\n${text}${mine.length > 0 ? `\n${mine.map(formatProblem).join('\n')}` : ''}`,
  );
}

async function gameId(dir: string): Promise<{ id: string; tileSize: number }> {
  const read = await readProjectSource(dir);
  if ('problems' in read)
    throw new ArtError(
      'TWC030',
      `The game config could not be read:\n${read.problems.map(formatProblem).join('\n')}`,
      'Fix the config (`flagstone validate`), or pass the game folder with --dir.',
    );
  const config: unknown = read.source.config;
  const id = typeof config === 'object' && config !== null && 'id' in config ? config.id : undefined;
  const tileSize = typeof config === 'object' && config !== null && 'tileSize' in config ? config.tileSize : undefined;
  if (typeof id !== 'string' || typeof tileSize !== 'number')
    throw new ArtError(
      'TWC030',
      'The game config has no id or tileSize.',
      'Fix the config (`flagstone validate`), or pass the game folder with --dir.',
    );
  return { id, tileSize };
}

async function tileset(p: ReturnType<typeof parse>, dir: string, json: boolean, io: Io): Promise<number> {
  const file = positional(p, 1, 'png', ART_USAGE);
  const name = nameOf(p);
  const game = await gameId(dir);
  const img = load(file);
  const size =
    p.values['tile-size'] === undefined ? game.tileSize : int('--tile-size', p.values['tile-size'], ART_USAGE);
  if (size !== game.tileSize)
    throw new ArtError(
      'TWA001',
      `--tile-size ${size} differs from the game's tileSize ${game.tileSize}; every tileset uses the game's.`,
      `Scale the image to ${game.tileSize} px tiles, or change tileSize in flagstone.config.ts.`,
    );
  const grid = fitting(img, size, size);
  if (grid === null) throw noFit(file, img, size, size);
  const count = grid.columns * grid.rows;
  let last = count - 1;
  while (last > 0 && cellEmpty(img, grid, last)) last--;
  // With --force over an existing tileset, its tile properties (tall, tags, ...) are kept.
  const tiles: Record<string, Record<string, unknown>> = {};
  const existing = join(dir, 'content', 'tilesets', `${name}.tileset.json`);
  if (p.values['force'] === true && existsSync(existing)) {
    const old: unknown = JSON.parse(readFileSync(existing, 'utf8'));
    const oldTiles = typeof old === 'object' && old !== null && 'tiles' in old ? old.tiles : undefined;
    if (typeof oldTiles === 'object' && oldTiles !== null)
      for (const [k, v] of Object.entries(oldTiles))
        if (Number(k) <= last && typeof v === 'object' && v !== null) tiles[k] = { ...v };
  }
  const opaque = str(p.values['opaque']);
  const blocking = str(p.values['blocking']);
  for (const [option, value, sight] of [
    ['--blocking', blocking, false],
    ['--opaque', opaque, true],
  ] as const) {
    if (value === undefined) continue;
    for (const i of indexList(option, value)) {
      if (i > last)
        throw new ArtError(
          'TWA005',
          `${option} names tile ${i}, but the tileset has tiles 0-${last}.`,
          `Run \`flagstone art inspect ${file}\` and use the numbers on its contact sheet.`,
        );
      tiles[String(i)] = { ...tiles[String(i)], blocksMove: true, ...(sight ? { blocksSight: true } : {}) };
    }
  }
  const animate = str(p.values['animate']);
  if (animate !== undefined)
    for (const part of animate.split(';').filter((x) => x.trim() !== '')) {
      const m = /^\s*([\d,\s-]+?)\s*(?:@\s*(\d+))?\s*$/.exec(part);
      if (m === null)
        throw new ArtError(
          'TWA005',
          `--animate has '${part}', which is not frames[@ms].`,
          "Write e.g. '95,99@600;12-15@200'.",
        );
      const frames = indexList('--animate', m[1] ?? '');
      const bad = frames.find((i) => i > last);
      if (bad !== undefined)
        throw new ArtError(
          'TWA005',
          `--animate names tile ${bad}, but the tileset has tiles 0-${last}.`,
          `Run \`flagstone art inspect ${file}\` and use the numbers on its contact sheet.`,
        );
      const ms = m[2] === undefined ? 300 : Number(m[2]);
      if (frames.length < 2 || ms < 1)
        throw new ArtError(
          'TWA005',
          `--animate '${part}' needs two or more frames and a time of 1 ms or more.`,
          "Write e.g. '95,99@600'.",
        );
      const first = String(frames[0]);
      tiles[first] = { ...tiles[first], animation: frames.map((tile) => ({ tile, ms })) };
    }
  const sorted = Object.fromEntries(Object.entries(tiles).sort((a, b) => Number(a[0]) - Number(b[0])));
  const value = {
    image: `${name}.png`,
    columns: grid.columns,
    count: last + 1,
    ...(grid.margin > 0 ? { margin: grid.margin } : {}),
    ...(grid.spacing > 0 ? { spacing: grid.spacing } : {}),
    tiles: sorted,
  };
  return commit(
    dir,
    `${game.id}:${name}`,
    {
      json: { file: `content/tilesets/${name}.tileset.json`, value },
      image: { from: file, file: `content/tilesets/${name}.png` },
    },
    p,
    json,
    io,
  );
}

interface Anim {
  frames: number[];
  ms: number;
}

/** `idle=0;walk=1-3@120` -> animations. */
export function parseAnims(spec: string, frames: number): Record<string, Anim> {
  const out: Record<string, Anim> = {};
  for (const part of spec.split(';').filter((s) => s.trim() !== '')) {
    const m = /^\s*([a-z0-9_]+)\s*=\s*([^@]+?)\s*(?:@\s*(\d+))?\s*$/.exec(part);
    if (m === null)
      throw new ArtError(
        'TWA005',
        `--anims has '${part}', which is not name=frames[@ms].`,
        "Write e.g. 'idle=0;walk=1-3@120' (lowercase names, frame numbers from the contact sheet).",
      );
    const list = indexList(`--anims ${m[1]}`, m[2] ?? '');
    const bad = list.find((f) => f >= frames);
    if (bad !== undefined)
      throw new ArtError(
        'TWA005',
        `--anims ${m[1]} uses frame ${bad}, but the sheet has frames 0-${frames - 1}.`,
        'Run `flagstone art inspect <png> --frame <W>x<H>` and use the numbers on its contact sheet.',
      );
    out[m[1] ?? ''] = { frames: list, ms: m[3] === undefined ? (list.length === 1 ? 1000 : 150) : Number(m[3]) };
  }
  if (Object.keys(out).length === 0)
    throw new ArtError('TWA005', '--anims is empty.', "Write e.g. 'idle=0;walk=1-3@120'.");
  return out;
}

const range = (from: number, n: number): number[] => Array.from({ length: n }, (_, i) => from + i);

/** Default animations for a sheet of `columns` x `rows` frames. */
export function defaultAnims(columns: number, rows: number): Record<string, Anim> {
  const walk = (frames: number[]): Anim => ({ frames, ms: frames.length === 1 ? 1000 : 150 });
  if (rows === 4) {
    const out: Record<string, Anim> = {
      idle: { frames: [0], ms: 1000 },
      walk: walk(range(0, columns)),
    };
    (['south', 'west', 'east', 'north'] as const).forEach((dir, r) => {
      out[`idle_${dir}`] = { frames: [r * columns], ms: 1000 };
      out[`walk_${dir}`] = walk(range(r * columns, columns));
    });
    return out;
  }
  return { idle: { frames: [0], ms: 1000 }, walk: walk(range(0, columns)) };
}

/** `0.5,0.6` -> { x, y }, each 0..1. */
function anchorOf(value: string): { x: number; y: number } {
  const m = /^\s*([\d.]+)\s*,\s*([\d.]+)\s*$/.exec(value);
  const x = Number(m?.[1]);
  const y = Number(m?.[2]);
  if (m === null || !(x >= 0 && x <= 1 && y >= 0 && y <= 1))
    throw new UsageError(`--anchor must be two fractions 0..1 like 0.5,0.6, not '${value}'.`, ART_USAGE);
  return { x, y };
}

const DIRECTIONS = ['south', 'west', 'east', 'north'] as const;

/**
 * `south+east,west,north,-` -> the directions each row of a sheet faces
 * (`-` or empty: none), for sheets whose rows are not south, west, east,
 * north.
 */
export function directionRows(value: string): string[][] {
  return value.split(',').map((row) =>
    row
      .split('+')
      .map((d) => d.trim())
      .filter((d) => d !== '' && d !== '-')
      .map((d) => {
        if (!(DIRECTIONS as readonly string[]).includes(d))
          throw new ArtError(
            'TWA005',
            `--directions has '${d}', which is not south, west, east or north.`,
            "List each row's direction, e.g. --directions south+east,west,north,- (+ joins two, - skips a row).",
          );
        return d;
      }),
  );
}

/** Sheets stacked top to bottom, left-aligned, padded with transparency to the widest. */
export function stack(images: readonly Image[]): Image {
  const width = Math.max(...images.map((i) => i.width));
  const height = images.reduce((sum, i) => sum + i.height, 0);
  const data = new Uint8Array(width * height * 4);
  let top = 0;
  for (const img of images) {
    for (let y = 0; y < img.height; y++)
      data.set(img.data.subarray(y * img.width * 4, (y + 1) * img.width * 4), (top + y) * width * 4);
    top += img.height;
  }
  return { width, height, data };
}

/** `Wolf_Walk.png` or `WolfWalk.png` -> `walk` when every file shares the prefix `wolf_`; else the whole name. */
function animNames(files: readonly string[]): string[] {
  const bases = files.map((f) =>
    basename(f, extname(f))
      .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, ''),
  );
  let prefix = bases[0] ?? '';
  for (const b of bases) while (!b.startsWith(prefix)) prefix = prefix.slice(0, -1);
  prefix = prefix.slice(0, prefix.lastIndexOf('_') + 1);
  return bases.map((b) => (bases.length > 1 ? b.slice(prefix.length) : b) || b);
}

async function sprite(p: ReturnType<typeof parse>, dir: string, json: boolean, io: Io): Promise<number> {
  const files = p.positionals.slice(1);
  if (files.length === 0) throw new UsageError('Missing <png>.', ART_USAGE);
  const name = nameOf(p);
  const frame = str(p.values['frame']);
  if (frame === undefined) throw new UsageError('Missing --frame <W>x<H>.', ART_USAGE);
  const [w, h] = frameSize(frame);
  const anchorArg = str(p.values['anchor']);
  const anchor = anchorArg === undefined ? undefined : anchorOf(anchorArg);
  const game = await gameId(dir);
  const images = files.map((f) => {
    const img = load(f);
    if (gridFor(img, w, h) === null)
      throw new ArtError(
        'TWA004',
        `${f} is ${img.width}x${img.height}, which does not divide into ${w}x${h} frames (sprite sheets have no margin or spacing).`,
        `Run \`flagstone art inspect ${f} --frame ${frame}\`, or crop the image to a multiple of ${w}x${h}.`,
      );
    return img;
  });
  const img = images.length === 1 ? (images[0] as Image) : stack(images);
  const grid = gridFor(img, w, h);
  if (grid === null)
    throw new ArtError('TWA004', 'The joined sheet does not divide into frames.', 'Use sheets of one frame size.');
  // Where each source sheet starts in the joined one: its first frame, and its frames per row.
  const names = animNames(files);
  let row = 0;
  const parts = images.map((im, i) => {
    const rows = im.height / h;
    const part = {
      file: files[i] ?? '',
      name: names[i] ?? `part${i}`,
      firstFrame: row * grid.columns,
      rows,
      columns: im.width / w,
    };
    row += rows;
    return part;
  });
  const anims = str(p.values['anims']);
  const msArg = p.values['ms'];
  const ms = msArg === undefined ? undefined : int('--ms', msArg, ART_USAGE);
  const dirArg = str(p.values['directions']);
  const rowDirs = dirArg === undefined ? undefined : directionRows(dirArg);
  let animations: Record<string, Anim>;
  if (anims !== undefined) animations = parseAnims(anims, grid.columns * grid.rows);
  else if (images.length === 1 && rowDirs === undefined) animations = defaultAnims(grid.columns, grid.rows);
  else {
    // One animation per sheet (named after its file; `idle`, `walk` for a
    // single sheet), from its first row; with --directions also one per
    // direction from the row that faces it.
    animations = {};
    const first = parts[0];
    const sheets =
      images.length === 1 && first !== undefined
        ? [
            { ...first, name: 'idle', columns: 1 },
            { ...first, name: 'walk' },
          ]
        : parts;
    for (const part of sheets) {
      const anim = (row: number): Anim => {
        const frames = range(part.firstFrame + row * grid.columns, part.columns);
        return { frames, ms: ms ?? (frames.length === 1 ? 1000 : 150) };
      };
      animations[part.name] = anim(0);
      (rowDirs ?? []).forEach((dirs, row) => {
        if (row >= part.rows) return;
        for (const d of dirs) animations[`${part.name}_${d}`] = anim(row);
      });
    }
  }
  const value = {
    image: `${name}.png`,
    frameWidth: w,
    frameHeight: h,
    ...(anchor === undefined ? {} : { anchor }),
    animations,
  };
  const joined = images.length > 1;
  // The joined sheet's layout, so --anims can name frames by sheet and row.
  const layout = parts.map((x) => ({ ...x, frames: `${x.firstFrame}-${x.firstFrame + x.rows * grid.columns - 1}` }));
  return commit(
    dir,
    `${game.id}:${name}`,
    {
      json: { file: `content/sprites/${name}.sprite.json`, value },
      image: {
        from: files[0] ?? '',
        file: `content/sprites/${name}.png`,
        ...(joined ? { bytes: writePng(img) } : {}),
      },
    },
    p,
    json,
    io,
    joined
      ? {
          data: { columns: grid.columns, layout },
          text: `Joined ${parts.length} sheets, ${grid.columns} frames per row:\n${layout
            .map((x) => `  ${x.file}: frames ${x.frames} (${x.rows} row(s), first ${x.firstFrame})`)
            .join('\n')}\n`,
        }
      : undefined,
  );
}

export async function artCommand(args: readonly string[], io: Io): Promise<number> {
  const p = parse(
    args,
    {
      dir: { type: 'string' },
      'tile-size': { type: 'string' },
      frame: { type: 'string' },
      out: { type: 'string' },
      region: { type: 'string' },
      name: { type: 'string' },
      blocking: { type: 'string' },
      animate: { type: 'string' },
      opaque: { type: 'string' },
      anims: { type: 'string' },
      anchor: { type: 'string' },
      directions: { type: 'string' },
      ms: { type: 'string' },
      force: { type: 'boolean' },
      'dry-run': { type: 'boolean' },
    },
    ART_USAGE,
  );
  const json = p.values['json'] === true;
  const dir = resolve(str(p.values['dir']) ?? '.');
  const sub = p.positionals[0];
  try {
    if (sub === 'inspect') return await inspect(p, dir, json, io);
    if (sub === 'tileset') return await tileset(p, dir, json, io);
    if (sub === 'sprite') return await sprite(p, dir, json, io);
  } catch (error) {
    if (error instanceof ArtError)
      return reportFailure(io, json, { code: error.code, message: error.message, fix: error.fix });
    throw error;
  }
  throw new UsageError(
    sub === undefined ? 'Missing <inspect|tileset|sprite>.' : `Unknown art command '${sub}'.`,
    ART_USAGE,
  );
}
