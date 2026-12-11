import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import type { Publishable } from './packages.ts';

/**
 * The API report (decision 0056): each public package's exported
 * declarations, read from its built `.d.ts` files by following the
 * entry points in `exports`. Comments are left out, so only changes to
 * names, types and signatures show up.
 */

/** One exported declaration. */
export interface ApiEntry {
  readonly name: string;
  /** The declaration as emitted, without comments. */
  readonly text: string;
  /** Whether a TSDoc comment precedes it. */
  readonly documented: boolean;
}

const DECLARATION =
  /^export (?:declare )?(?:abstract )?(?:function|const|let|class|interface|type|enum|namespace) ([A-Za-z_$][\w$]*)/;
const REEXPORT = /^export (type )?\{([^}]*)\} from ['"](.+)['"];?$/;
const STAR = /^export \* from ['"](.+)['"];?$/;

/** The text of a `.d.ts` file with each top-level statement on one logical entry. */
function statements(file: string): { text: string; documented: boolean }[] {
  const lines = readFileSync(file, 'utf8').split('\n');
  const out: { text: string; documented: boolean }[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i] ?? '';
    if (line.startsWith('/**') || line.startsWith(' *') || line.startsWith('//') || line.trim() === '') {
      i++;
      continue;
    }
    const documented = (lines[i - 1] ?? '').trimEnd().endsWith('*/');
    const body: string[] = [];
    let depth = 0;
    for (; i < lines.length; i++) {
      const current = lines[i] ?? '';
      const trimmed = current.trim();
      if (trimmed.startsWith('/**') || trimmed.startsWith('*') || trimmed.startsWith('//')) continue;
      body.push(current);
      for (const ch of current) {
        if (ch === '{' || ch === '(' || ch === '[') depth++;
        else if (ch === '}' || ch === ')' || ch === ']') depth--;
      }
      if (depth <= 0 && (trimmed.endsWith(';') || trimmed === '}')) {
        i++;
        break;
      }
    }
    out.push({ text: body.join('\n'), documented });
  }
  return out;
}

/** `./x.ts` or `./x.js` from a declaration file, as the `.d.ts` beside it. */
function declarationOf(from: string, specifier: string): string | undefined {
  if (!specifier.startsWith('.')) return undefined;
  const base = resolve(dirname(from), specifier).replace(/\.(ts|js)$/, '');
  return [`${base}.d.ts`, join(base, 'index.d.ts')].find((f) => existsSync(f));
}

/** Every declaration a `.d.ts` file exports, by exported name, following re-exports. */
export function exportsOf(file: string, seen = new Set<string>()): Map<string, ApiEntry[]> {
  const out = new Map<string, ApiEntry[]>();
  if (seen.has(file)) return out;
  seen.add(file);
  const add = (name: string, entry: ApiEntry): void => {
    out.set(name, [...(out.get(name) ?? []), entry]);
  };
  for (const s of statements(file)) {
    const flat = s.text.replace(/\s+/g, ' ').trim();
    const star = STAR.exec(flat);
    if (star?.[1] !== undefined) {
      const target = declarationOf(file, star[1]);
      if (target !== undefined) for (const [n, e] of exportsOf(target, new Set(seen))) for (const x of e) add(n, x);
      continue;
    }
    const re = REEXPORT.exec(flat);
    if (re?.[2] !== undefined && re[3] !== undefined) {
      const target = declarationOf(file, re[3]);
      const inner = target === undefined ? new Map<string, ApiEntry[]>() : exportsOf(target, new Set(seen));
      for (const part of re[2].split(',')) {
        const spec = part.trim().replace(/^type /, '');
        if (spec === '') continue;
        const [local, exported] = spec.split(/ as /).map((x) => x.trim());
        if (local === undefined) continue;
        const name = exported ?? local;
        const found = inner.get(local);
        if (found === undefined) add(name, { name, text: `export { ${spec} } from '${re[3]}';`, documented: true });
        else for (const e of found) add(name, { ...e, name });
      }
      continue;
    }
    const decl = DECLARATION.exec(s.text);
    if (decl?.[1] !== undefined) add(decl[1], { name: decl[1], text: s.text, documented: s.documented });
  }
  return out;
}

/** The `types` files of a package's `exports`, by subpath. */
function entryPoints(p: Publishable): Map<string, string> {
  const pkg = JSON.parse(readFileSync(join(p.dir, 'package.json'), 'utf8')) as { exports?: Record<string, unknown> };
  const out = new Map<string, string>();
  const typesIn = (value: unknown): string[] => {
    if (typeof value !== 'object' || value === null) return [];
    if ('types' in value && typeof value.types === 'string') return [value.types];
    return Object.values(value).flatMap(typesIn);
  };
  for (const [subpath, value] of Object.entries(pkg.exports ?? {}))
    for (const types of typesIn(value)) {
      const file = join(p.dir, types);
      if (![...out.values()].includes(file)) out.set(`${subpath}${out.has(subpath) ? ` (${types})` : ''}`, file);
    }
  return out;
}

/** The report text of one package, and its exports without TSDoc. */
export function apiReport(p: Publishable): { text: string; undocumented: string[] } {
  const parts = [`# ${p.name}\n\nGenerated by \`pnpm api:update\` from the built declarations (decision 0056).\n`];
  const undocumented: string[] = [];
  for (const [subpath, file] of entryPoints(p)) {
    parts.push(`## ${subpath}\n`);
    const all = exportsOf(file);
    const entries = [...all].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    const documented = (name: string): boolean => all.get(name)?.some((e) => e.documented) === true;
    for (const [name, list] of entries) {
      // A schema and the type inferred from it share one comment.
      const pair = name.endsWith('Schema') ? name.slice(0, -'Schema'.length) : `${name}Schema`;
      if (!documented(name) && !documented(pair)) undocumented.push(`${subpath}:${name}`);
      parts.push(['```ts', ...list.map((e) => e.text), '```', ''].join('\n'));
    }
  }
  return { text: `${parts.join('\n').trimEnd()}\n`, undocumented };
}

/** Where a package's report lives: `api/<folder>.api.md`. */
export function reportPath(root: string, p: Publishable): string {
  return join(root, 'api', `${relative(join(p.dir, '..'), p.dir)}.api.md`);
}
