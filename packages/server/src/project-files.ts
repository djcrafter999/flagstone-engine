import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  ASSET_EXTENSIONS,
  fileText,
  type ImageInfo,
  loadProject,
  type Problem,
  type Project,
  type ProjectSource,
  type ValidateOptions,
  validateProject,
} from '@flagstone-engine/schema';
import { type AnyScriptDef, isScriptDef, moduleValidateOptions, resolveModules } from '@flagstone-engine/sim';
import type { ProjectWriter } from './live-editing.ts';
import { CONFIG_FILE } from './load.ts';

/** Width and height from a PNG header, or null if the bytes are not a PNG. */
export function pngSize(bytes: Uint8Array): ImageInfo {
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  if (bytes.length < 24 || sig.some((b, i) => bytes[i] !== b)) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

function walk(root: string, dir: string, out: string[]): void {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(root, full, out);
    else if (entry.isFile()) out.push(relative(root, full).split(sep).join('/'));
  }
}

let configLoads = 0;

/** Reads a game folder: evaluates `flagstone.config.ts` and reads every JSON file and PNG size under `content/`. */
export async function readProjectSource(dir: string): Promise<{ source: ProjectSource } | { problems: Problem[] }> {
  const root = resolve(dir);
  const configPath = join(root, CONFIG_FILE);
  const problem = (code: string, message: string, fix: string): { problems: Problem[] } => ({
    problems: [{ code, severity: 'error', file: CONFIG_FILE, path: '/', message, fix }],
  });
  if (!existsSync(configPath))
    return problem('TW1009', `No ${CONFIG_FILE} in ${root}.`, 'Run the command in a game folder, or pass its path.');
  let mod: unknown;
  try {
    // A fresh URL each time so an edited config is read again (Vite strips `?t=`).
    configLoads += 1;
    mod = await import(`${pathToFileURL(configPath).href}?load=${Date.now()}-${configLoads}`);
  } catch (error) {
    return problem(
      'TW1010',
      `${CONFIG_FILE} failed to load: ${error instanceof Error ? error.message : String(error)}`,
      'Fix the error in the config or the files it imports.',
    );
  }
  const config = typeof mod === 'object' && mod !== null && 'default' in mod ? mod.default : undefined;
  if (config === undefined)
    return problem(
      'TW1011',
      `${CONFIG_FILE} has no default export.`,
      'End the file with `export default defineGame({...})`.',
    );
  const paths: string[] = [];
  walk(root, join(root, 'content'), paths);
  const files = new Map<string, string>();
  const images = new Map<string, ImageInfo>();
  const assets = new Set<string>();
  for (const path of paths.sort()) {
    const full = join(root, ...path.split('/'));
    if (path.endsWith('.json')) files.set(path, readFileSync(full, 'utf8'));
    else if (path.endsWith('.png')) images.set(path, pngSize(readFileSync(full)));
    else if (ASSET_EXTENSIONS.some((e) => path.toLowerCase().endsWith(e))) assets.add(path);
  }
  return { source: { configFile: CONFIG_FILE, config, files, images, assets } };
}

/** A game folder that was opened. `project` is null when the config can't be used. */
export interface OpenProjectResult {
  readonly dir: string;
  readonly project: Project | null;
  /** Load and validation problems, errors first. */
  readonly problems: Problem[];
  /** The scripts in the game's `scripts/` folder. */
  readonly scripts: readonly AnyScriptDef[];
}

/**
 * Loads and validates a project with its modules' content and entity
 * types. `scripts`, when given, are the script IDs references must name.
 */
export function loadGame(
  source: ProjectSource,
  scripts?: ReadonlySet<string>,
): { project: Project | null; problems: Problem[] } {
  const raw = source.config;
  const entries =
    typeof raw === 'object' && raw !== null && 'modules' in raw && Array.isArray(raw.modules) ? raw.modules : [];
  const modules = resolveModules(entries, 'flagstone:server-module', source.configFile);
  const loaded = loadProject(source, { contentTypes: modules.contentTypes });
  const project = loaded.project;
  const problems = [
    ...loaded.problems,
    ...modules.problems,
    ...(project === null
      ? []
      : validateProject(project, {
          ...moduleValidateOptions(modules),
          ...(scripts === undefined ? {} : { scripts }),
        })),
  ];
  problems.sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'error' ? -1 : 1));
  return { project, problems };
}

/** Validation options for a loaded project: its modules' entity and content types (scripts not checked). */
export function gameValidateOptions(project: Project): ValidateOptions {
  const modules = resolveModules(project.config.modules, 'flagstone:server-module', project.configFile);
  return moduleValidateOptions(modules);
}

let scriptLoads = 0;

/** Imports every `.ts` / `.js` file under `scripts/` and collects the scripts they export. */
export async function loadScripts(dir: string): Promise<{ scripts: AnyScriptDef[]; problems: Problem[] }> {
  const root = resolve(dir);
  const files: string[] = [];
  walk(root, join(root, 'scripts'), files);
  const scripts: AnyScriptDef[] = [];
  const problems: Problem[] = [];
  const where = new Map<string, string>();
  for (const file of files.filter((f) => /\.(ts|js|mjs)$/.test(f) && !f.endsWith('.d.ts')).sort()) {
    let mod: unknown;
    try {
      scriptLoads += 1;
      mod = await import(`${pathToFileURL(join(root, ...file.split('/'))).href}?load=${Date.now()}-${scriptLoads}`);
    } catch (error) {
      problems.push({
        code: 'TW1215',
        severity: 'error',
        file,
        path: '/',
        message: `Script file failed to load: ${error instanceof Error ? error.message : String(error)}`,
        fix: 'Fix the error in the file or the files it imports.',
      });
      continue;
    }
    const found = Object.values(typeof mod === 'object' && mod !== null ? mod : {})
      .flatMap((v: unknown) => (Array.isArray(v) ? v : [v]))
      .filter(isScriptDef);
    if (found.length === 0)
      problems.push({
        code: 'TW1217',
        severity: 'warning',
        file,
        path: '/',
        message: 'This file exports no scripts.',
        fix: "Export one: `export const name = defineScript('game:name', (ctx, args) => {...})`.",
      });
    for (const script of found) {
      if (scripts.includes(script)) continue;
      const first = where.get(script.id);
      if (first !== undefined) {
        problems.push({
          code: 'TW1216',
          severity: 'error',
          file,
          path: '/',
          message: `Script '${script.id}' is also defined in ${first}.`,
          fix: 'Give one of them another ID.',
        });
        continue;
      }
      where.set(script.id, file);
      scripts.push(script);
    }
  }
  return { scripts, problems };
}

/** Reads, loads and validates a game folder, with its modules and scripts. */
export async function openProject(dir: string): Promise<OpenProjectResult> {
  const root = resolve(dir);
  const read = await readProjectSource(root);
  if ('problems' in read) return { dir: root, project: null, problems: read.problems, scripts: [] };
  const loadedScripts = await loadScripts(root);
  const game = loadGame(read.source, new Set(loadedScripts.scripts.map((s) => s.id)));
  const problems = [...loadedScripts.problems, ...game.problems];
  problems.sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'error' ? -1 : 1));
  return { dir: root, project: game.project, problems, scripts: loadedScripts.scripts };
}

/**
 * Writes the files edit operations touched: new text where it changed,
 * deletions where a file should no longer exist. Updates `project.sources`.
 */
export function writeProjectFiles(
  dir: string,
  project: Project,
  touched: readonly string[],
): { written: string[]; deleted: string[] } {
  const root = resolve(dir);
  const written: string[] = [];
  const deleted: string[] = [];
  for (const path of touched) {
    const full = resolve(root, ...path.split('/'));
    if (!full.startsWith(root + sep)) throw new Error(`Refusing to write outside the project: ${path}`);
    const text = fileText(project, path);
    if (text === null) {
      if (existsSync(full)) {
        rmSync(full);
        deleted.push(path);
      }
      project.sources.delete(path);
      continue;
    }
    if (!existsSync(full) || readFileSync(full, 'utf8') !== text) {
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, text);
      written.push(path);
    }
    project.sources.set(path, text);
  }
  return { written, deleted };
}

/**
 * A `ProjectWriter` for a game folder: writes the files live edits touch
 * and remembers their text, so a change on disk can be told apart from
 * the server's own writes.
 */
export function folderWriter(dir: string): ProjectWriter {
  const root = resolve(dir);
  const mine = new Map<string, string | null>();
  return {
    write(project, touched) {
      const out = writeProjectFiles(root, project, touched);
      for (const f of out.written) mine.set(f, project.sources.get(f) ?? null);
      for (const f of out.deleted) mine.set(f, null);
      return out;
    },
    external(files) {
      const out = files.filter((f) => {
        if (!mine.has(f)) return true;
        const full = resolve(root, ...f.split('/'));
        if (!full.startsWith(root + sep)) return true;
        const now = existsSync(full) ? readFileSync(full, 'utf8') : null;
        return now !== mine.get(f);
      });
      for (const f of files) mine.delete(f);
      return out;
    },
  };
}
