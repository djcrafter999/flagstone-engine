import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { parse, positional, str, UsageError } from './args.ts';
import { CLI_VERSION, ENGINE_CHECKOUT, TEMPLATE_DIR } from './engine.ts';
import { type Io, reportFailure, reportOk } from './output.ts';

export const NEW_USAGE = `Usage: flagstone new <folder> [--id <id>] [--name <title>] [--json]

Creates a game in <folder> (which must not exist or be empty) from the
engine's template: a village with an elder who gives a quest by dialogue,
a forest with rats, items, loot, scenario tests and placeholder art, on
the kit-rpg modules. It is set up as its own repository and Claude Code
project: CLAUDE.md, docs/design.md, CREDITS.md, art-source/ for art packs
(ignored by git), .claude/settings.json, a CI workflow, .nvmrc and deploy/.

  --id <id>      game ID (default: the folder name, lowercased, with _ for
                 other characters); it prefixes every content ID
  --name <title> shown title (default: the folder name)

From a checkout of the engine, the game's package.json points at it with
link: paths and node_modules/ links to it at once, so no install is
needed. From the npm packages, the game depends on this version of them:
run npm install in the new folder.
`;

const TEMPLATE_ID = 'mygame';
const TEMPLATE_NAME = 'My Game';
const SKIP = new Set(['node_modules', 'data', 'package.json', '.tmp']);
/** Art packs stay in art-source/ (only its README is committed). */
const GITIGNORE = 'node_modules/\ndata/\ndist/\nart-source/*\n!art-source/README.md\n.env\ndeploy/.env\n';
const TEXT = /(\.(ts|json|md|yaml|service|timer)|^Dockerfile|^Caddyfile)$/;

/** `My Cool-Game!` -> `my_cool-game_`, trimmed to a valid game ID. */
export function gameIdOf(folder: string): string {
  const id = folder
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^[^a-z]+/, '')
    .replace(/_+$/, '');
  return id === '' ? 'game' : id;
}

/** The checkout's package directory of `@flagstone-engine/<name>`. */
function enginePackage(checkout: string, name: string): string | undefined {
  const short = name.replace(/^@flagstone-engine\//, '');
  return ['packages', 'modules']
    .map((group) => join(checkout, group, short))
    .find((dir) => existsSync(join(dir, 'package.json')));
}

function textFiles(dir: string, out: string[]): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) textFiles(path, out);
    else if (TEXT.test(name)) out.push(path);
  }
  return out;
}

interface TemplatePackage {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

export async function newCommand(args: readonly string[], io: Io): Promise<number> {
  const p = parse(args, { id: { type: 'string' }, name: { type: 'string' } }, NEW_USAGE);
  const json = p.values['json'] === true;
  const folder = positional(p, 0, 'folder', NEW_USAGE);
  if (p.positionals.length > 1) throw new UsageError(`Unexpected '${p.positionals[1] ?? ''}'.`, NEW_USAGE);
  const target = resolve(folder);
  const id = str(p.values['id']) ?? gameIdOf(basename(target));
  if (!/^[a-z][a-z0-9_-]*$/.test(id))
    throw new UsageError(`'${id}' is not a game ID.`, 'Use lowercase letters, digits, _ or -, starting with a letter.');
  const title = str(p.values['name']) ?? basename(target);
  if (existsSync(target) && readdirSync(target).length > 0)
    return reportFailure(io, json, {
      code: 'TWC037',
      message: `${target} already exists and is not empty.`,
      fix: 'Pick a new folder name, or empty the folder first.',
    });
  if (!existsSync(join(TEMPLATE_DIR, 'flagstone.config.ts')))
    return reportFailure(io, json, {
      code: 'TWC038',
      message: `The game template is missing (${TEMPLATE_DIR}).`,
      fix: 'Run flagstone from a complete Flagstone checkout.',
    });

  mkdirSync(target, { recursive: true });
  cpSync(TEMPLATE_DIR, target, {
    recursive: true,
    filter: (src) => !SKIP.has(relative(TEMPLATE_DIR, src).split(/[\\/]/)[0] ?? ''),
  });
  const idWord = new RegExp(`\\b${TEMPLATE_ID}\\b`, 'g');
  for (const file of textFiles(target, [])) {
    const text = readFileSync(file, 'utf8');
    const next = text.replaceAll(TEMPLATE_NAME, title).replace(idWord, id);
    if (next !== text) writeFileSync(file, next);
    // deploy/mygame.service -> deploy/<id>.service
    const name = basename(file);
    if (name.startsWith(`${TEMPLATE_ID}.`) || name.startsWith(`${TEMPLATE_ID}-`))
      renameSync(file, join(dirname(file), id + name.slice(TEMPLATE_ID.length)));
  }

  // package.json: from a checkout, engine packages as link: paths and node_modules links so it
  // runs at once; installed, engine packages at this CLI's version (decision 0054).
  const template = JSON.parse(readFileSync(join(TEMPLATE_DIR, 'package.json'), 'utf8')) as TemplatePackage;
  const checkout = ENGINE_CHECKOUT;
  const resolved = (deps: Record<string, string> | undefined): Record<string, string> => {
    const out: Record<string, string> = {};
    for (const [name, version] of Object.entries(deps ?? {})) {
      if (!name.startsWith('@flagstone-engine/')) out[name] = version;
      else if (checkout === null) out[name] = `^${CLI_VERSION}`;
      else {
        const dir = enginePackage(checkout, name);
        out[name] = dir === undefined ? version : `link:${dir}`;
      }
    }
    return out;
  };
  const dependencies = resolved({ ...template.dependencies, '@flagstone-engine/cli': 'workspace:*' });
  const pkg = {
    name: id,
    version: '0.1.0',
    private: true,
    type: 'module',
    scripts: { dev: 'flagstone dev', test: 'flagstone test', build: 'flagstone build', start: 'flagstone start' },
    engines: { node: '>=24.11.0' },
    dependencies: Object.fromEntries(Object.entries(dependencies).sort(([a], [b]) => (a < b ? -1 : 1))),
    devDependencies: resolved(template.devDependencies),
  };
  writeFileSync(join(target, 'package.json'), `${JSON.stringify(pkg, null, 2)}\n`);
  writeFileSync(join(target, '.gitignore'), GITIGNORE);
  const missing: string[] = [];
  if (checkout === null) missing.push(...Object.keys(pkg.dependencies), ...Object.keys(pkg.devDependencies));
  else {
    for (const name of [...Object.keys(pkg.dependencies), ...Object.keys(pkg.devDependencies)]) {
      const source = name.startsWith('@flagstone-engine/')
        ? enginePackage(checkout, name)
        : join(checkout, 'node_modules', name);
      if (source === undefined || !existsSync(source)) {
        missing.push(name);
        continue;
      }
      const link = join(target, 'node_modules', ...name.split('/'));
      mkdirSync(join(link, '..'), { recursive: true });
      symlinkSync(realpathSync(source), link, 'dir');
    }
    // `npx flagstone` in the game folder runs this engine's CLI.
    const bin = join(checkout, 'packages', 'cli', 'dist', 'bin.js');
    mkdirSync(join(target, 'node_modules', '.bin'), { recursive: true });
    writeFileSync(join(target, 'node_modules', '.bin', 'flagstone'), `#!/bin/sh\nexec node "${bin}" "$@"\n`, {
      mode: 0o755,
    });
  }

  const where = relative(process.cwd(), target) || '.';
  const text = [
    `Created game '${id}' in ${target}.`,
    ...(checkout === null
      ? ['Next:', `  cd ${where}`, '  npm install']
      : [
          ...(missing.length === 0 ? [] : [`Not linked (run pnpm install there): ${missing.join(', ')}.`]),
          'Next:',
          `  cd ${where}`,
        ]),
    '  npx flagstone validate',
    '  npx flagstone dev      (open the printed URL)',
    '  read AUTHORING.md       (how to make the game; CLAUDE.md for agents)',
    '  git init                (then see "Start a game with Claude Code" in the docs)',
  ].join('\n');
  return reportOk(io, json, { dir: target, id, name: title, missing }, text);
}
