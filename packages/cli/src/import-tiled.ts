import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { mapFiles, type Problem, validateProject } from '@flagstone-engine/schema';
import { gameValidateOptions, openProject, pngSize, writeProjectFiles } from '@flagstone-engine/server';
import { importTiled } from '@flagstone-engine/tiled-import';
import { parse, positional, str, UsageError } from './args.ts';
import { type Io, reportProblems } from './output.ts';

export const IMPORT_TILED_USAGE = `Usage: flagstone import-tiled <file.tmj> --as <name> [--dir <game>] [--force] [--dry-run] [--json]

Converts an orthogonal Tiled map saved as JSON, with its tilesets (.tsj or
embedded), into content/maps/<name>/ and content/tilesets/. Tile layer
names choose floor and pass: f1/sorted/walls (all parts but the name are
optional). Objects become placed entities; their Class is the entity type
and their custom properties the props (to.map, or a class property, nests).
Tile properties blocksMove, blocksSight, moveCost, tall and tags (comma-
separated) and tile animations are kept. Everything else is a warning.
--force replaces a map or tileset with the same ID.
`;

const readJson = (file: string): unknown => {
  if (!existsSync(file)) return undefined;
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
};

/** `flagstone import-tiled <file.tmj> --as <name>`: exits 1 on errors; warnings alone pass. */
export async function importTiledCommand(argv: readonly string[], io: Io): Promise<number> {
  const args = parse(
    argv,
    { as: { type: 'string' }, dir: { type: 'string' }, force: { type: 'boolean' }, 'dry-run': { type: 'boolean' } },
    IMPORT_TILED_USAGE,
  );
  const json = args.values.json === true;
  const file = positional(args, 0, 'file.tmj', IMPORT_TILED_USAGE);
  const name = str(args.values.as);
  if (name === undefined || !/^[a-z0-9_-]+$/.test(name))
    throw new UsageError(
      '--as must name the new map: lowercase letters, digits, _ or -.',
      'For example: flagstone import-tiled maps/town.tmj --as town',
    );
  const dir = str(args.values.dir) ?? '.';
  const opened = await openProject(dir);
  if (opened.project === null || opened.problems.some((p) => p.severity === 'error'))
    return reportProblems(io, json, opened.problems);
  const project = opened.project;
  const mapFile = relative('.', resolve(file)).split(sep).join('/');
  const tmj = readJson(file);
  if (tmj === undefined || tmj === null) {
    const problem: Problem = {
      code: 'TW1060',
      severity: 'error',
      file: mapFile,
      path: '/',
      message: tmj === undefined ? 'The file does not exist.' : 'The file is not JSON.',
      fix: 'Save the map from Tiled as JSON (File > Save As... > .tmj).',
    };
    return reportProblems(io, json, [problem]);
  }
  const mapDir = dirname(resolve(file));
  const result = importTiled({
    map: tmj,
    mapFile,
    readTileset: (source) => readJson(join(mapDir, ...source.split('/'))) ?? undefined,
    gameId: project.config.id,
    mapName: name,
    tileSize: project.config.tileSize,
  });
  const problems = [...result.problems];
  const map = result.map;
  if (map === null) return reportProblems(io, json, problems);
  const force = args.values.force === true;
  const taken = [
    ...(project.maps.has(map.id) ? [map.id] : []),
    ...result.tilesets.filter((t) => project.tilesets.has(t.id)).map((t) => t.id),
  ];
  if (taken.length > 0 && !force)
    problems.push({
      code: 'TW1069',
      severity: 'error',
      file: mapFile,
      path: '/',
      message: `The game already has ${taken.join(', ')}.`,
      fix: 'Pick another name with --as, or pass --force to replace them.',
    });
  for (const image of result.images) {
    const from = join(mapDir, ...image.from.split('/'));
    if (!existsSync(from))
      problems.push({
        code: 'TW1062',
        severity: 'error',
        file: mapFile,
        path: '/tilesets',
        message: `Tileset image '${image.from}' does not exist.`,
        fix: 'Keep the images where the tilesets expect them.',
      });
    else project.images.set(image.to, pngSize(readFileSync(from)));
  }
  if (problems.some((p) => p.severity === 'error')) return reportProblems(io, json, problems);
  const old = project.maps.get(map.id);
  for (const t of result.tilesets) project.tilesets.set(t.id, t);
  project.maps.set(map.id, map);
  const touched = [
    ...result.tilesets.map((t) => t.file),
    ...mapFiles(map),
    ...(old === undefined ? [] : mapFiles(old)),
  ];
  const dryRun = args.values['dry-run'] === true;
  const files = dryRun ? { written: touched, deleted: [] } : writeProjectFiles(dir, project, [...new Set(touched)]);
  const copied: string[] = dryRun ? result.images.map((i) => i.to) : [];
  if (!dryRun)
    for (const image of result.images) {
      const to = resolve(dir, ...image.to.split('/'));
      mkdirSync(dirname(to), { recursive: true });
      copyFileSync(join(mapDir, ...image.from.split('/')), to);
      copied.push(image.to);
    }
  problems.push(...validateProject(project, gameValidateOptions(project)));
  if (!json) {
    const verb = dryRun ? 'Would write' : 'Wrote';
    io.out(
      `Imported ${mapFile} as ${map.id} (${map.meta.width}x${map.meta.height}, floors ${map.meta.floors.join(', ')}, ` +
        `${map.entities.length} entities). ${verb} ${files.written.length + copied.length} file(s).\n`,
    );
  }
  return reportProblems(io, json, problems, {
    map: map.id,
    tilesets: result.tilesets.map((t) => t.id),
    dryRun,
    written: [...files.written, ...copied],
  });
}
