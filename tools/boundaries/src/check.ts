import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { dirname, join, relative, resolve, sep } from 'node:path';
import {
  ENGINE_PACKAGES,
  type EnginePackagePolicy,
  MODULE_MAY_IMPORT,
  NONDETERMINISTIC_APIS,
  RESTRICTED_EXTERNALS,
} from './policy.ts';
import { blankSource, findImports, lineAt, packageOf } from './scan.ts';

/** Stable codes for boundary problems. */
export type ViolationCode =
  | 'TWB001' // engine package imports an engine package it may not
  | 'TWB002' // engine package imports a module
  | 'TWB003' // Node built-in in code that must also run in browsers, or in browser code
  | 'TWB004' // restricted third-party package outside the packages allowed to use it
  | 'TWB005' // relative import reaches outside its own package
  | 'TWB006' // nondeterministic API in simulation code
  | 'TWB007' // package.json declares a dependency the policy forbids
  | 'TWB008'; // engine package missing from the policy

/** One broken rule, with where it is and how to fix it. */
export interface Violation {
  readonly code: ViolationCode;
  /** Path relative to the checked root, with forward slashes. */
  readonly file: string;
  /** 1-based line, or 0 when the problem is the whole file. */
  readonly line: number;
  readonly message: string;
  readonly fix: string;
}

type Kind = 'engine' | 'module' | 'tool';

interface WorkspacePackage {
  readonly name: string;
  /** Directory name, e.g. `sim`. */
  readonly id: string;
  readonly kind: Kind;
  readonly dir: string;
  readonly manifest: Manifest;
}

interface Manifest {
  readonly name?: unknown;
  readonly dependencies?: unknown;
  readonly peerDependencies?: unknown;
  readonly optionalDependencies?: unknown;
}

const KIND_DIRS: readonly [string, Kind][] = [
  ['packages', 'engine'],
  ['modules', 'module'],
  ['tools', 'tool'],
];

const SOURCE_FILE = /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
const NODE_BUILTINS = new Set(builtinModules);

function isNodeBuiltin(specifier: string): boolean {
  return specifier.startsWith('node:') || NODE_BUILTINS.has(packageOf(specifier));
}

function readJson(path: string): Manifest {
  const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
  return typeof parsed === 'object' && parsed !== null ? parsed : {};
}

function discover(root: string): WorkspacePackage[] {
  const found: WorkspacePackage[] = [];
  for (const [folder, kind] of KIND_DIRS) {
    const base = join(root, folder);
    if (!existsSync(base)) continue;
    for (const id of readdirSync(base).sort()) {
      const dir = join(base, id);
      const manifestPath = join(dir, 'package.json');
      if (!statSync(dir).isDirectory() || !existsSync(manifestPath)) continue;
      const manifest = readJson(manifestPath);
      const name = typeof manifest.name === 'string' ? manifest.name : id;
      found.push({ name, id, kind, dir, manifest });
    }
  }
  return found;
}

function listSources(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...listSources(path));
    else if (SOURCE_FILE.test(entry.name) && !entry.name.endsWith('.d.ts')) files.push(path);
  }
  return files.sort();
}

function depNames(manifest: Manifest): string[] {
  const names: string[] = [];
  for (const field of [manifest.dependencies, manifest.peerDependencies, manifest.optionalDependencies]) {
    if (typeof field === 'object' && field !== null) names.push(...Object.keys(field));
  }
  return names.sort();
}

/** The part of a module a file belongs to, from its name: `src/server.ts`, `src/server/x.ts`. */
function modulePart(srcRelative: string): 'shared' | 'server' | 'client' | 'editor' | 'other' {
  const first = srcRelative.split(/[\\/]/)[0] ?? '';
  const stem = first.replace(SOURCE_FILE, '');
  if (stem === 'shared' || stem === 'server' || stem === 'client' || stem === 'editor') return stem;
  return 'other';
}

interface FileRules {
  readonly owner: WorkspacePackage;
  readonly policy: EnginePackagePolicy | undefined;
  readonly banNodeBuiltins: boolean;
  readonly deterministic: boolean;
}

/** Checks the whole repository rooted at `root` and returns every violation found. */
export function checkRepo(root: string): Violation[] {
  const absRoot = resolve(root);
  const rel = (path: string): string => relative(absRoot, path).split(sep).join('/');
  const packages = discover(absRoot);
  const byName = new Map(packages.map((p) => [p.name, p]));
  const violations: Violation[] = [];

  const importAllowed = (from: WorkspacePackage, policy: EnginePackagePolicy | undefined, target: WorkspacePackage) => {
    if (from.kind === 'tool') return true;
    if (from.kind === 'module') return target.kind === 'module' || MODULE_MAY_IMPORT.includes(target.id);
    if (target.kind === 'module') return false;
    return target.kind === 'engine' && (policy?.mayImport.includes(target.id) ?? false);
  };

  const checkTarget = (
    rules: FileRules,
    target: string,
    file: string,
    line: number,
    via: 'import' | 'package.json',
  ): void => {
    const { owner, policy } = rules;
    const label = owner.kind === 'engine' ? owner.id : owner.name;
    const code: ViolationCode | undefined = via === 'package.json' ? 'TWB007' : undefined;
    const workspaceTarget = byName.get(packageOf(target));
    if (workspaceTarget !== undefined && workspaceTarget !== owner) {
      if (!importAllowed(owner, policy, workspaceTarget)) {
        const toModule = owner.kind === 'engine' && workspaceTarget.kind === 'module';
        violations.push({
          code: code ?? (toModule ? 'TWB002' : 'TWB001'),
          file,
          line,
          message: toModule
            ? `Engine package '${label}' depends on module '${workspaceTarget.name}'. The core has no knowledge of modules.`
            : `'${label}' may not depend on '${workspaceTarget.name}'.`,
          fix: toModule
            ? 'Define an extension point in the engine (registry, event or interface) and let the module register itself.'
            : `Allowed for '${label}': ${allowedList(owner, policy)}. Move the shared code down into one of those, or change tools/boundaries/src/policy.ts and say why.`,
        });
      }
      return;
    }
    if (owner.kind !== 'tool') {
      for (const restricted of RESTRICTED_EXTERNALS) {
        const matches = restricted.names.some((n) => target === n || packageOf(target) === n);
        if (matches && !(owner.kind === 'engine' && restricted.onlyIn.includes(owner.id))) {
          violations.push({
            code: code ?? 'TWB004',
            file,
            line,
            message: `'${label}' uses '${target}', which only ${restricted.onlyIn.join(' and ')} may use.`,
            fix: `Go through the interface that ${restricted.onlyIn.join('/')} implements instead of using '${target}' directly.`,
          });
          return;
        }
      }
    }
    if (rules.banNodeBuiltins && (isNodeBuiltin(target) || target === '@types/node')) {
      violations.push({
        code: code ?? 'TWB003',
        file,
        line,
        message: `'${label}' uses Node built-in '${target}', but this code must also run in browsers.`,
        fix: 'Keep this code free of Node APIs; put Node-only code in server, cli or a module server part and pass results in.',
      });
    }
  };

  for (const pkg of packages) {
    const policy = pkg.kind === 'engine' ? ENGINE_PACKAGES[pkg.id] : undefined;
    const manifestFile = rel(join(pkg.dir, 'package.json'));
    if (pkg.kind === 'engine' && policy === undefined) {
      violations.push({
        code: 'TWB008',
        file: manifestFile,
        line: 0,
        message: `Engine package '${pkg.id}' is not listed in the dependency policy.`,
        fix: 'Add it to ENGINE_PACKAGES in tools/boundaries/src/policy.ts and to the table in docs/02-architecture.md.',
      });
      continue;
    }
    const pkgRules: FileRules = {
      owner: pkg,
      policy,
      banNodeBuiltins: policy !== undefined && policy.runtime !== 'node',
      deterministic: false,
    };
    for (const dep of depNames(pkg.manifest)) checkTarget(pkgRules, dep, manifestFile, 0, 'package.json');

    const srcDir = join(pkg.dir, 'src');
    for (const path of listSources(srcDir)) {
      const file = rel(path);
      const part = pkg.kind === 'module' ? modulePart(relative(srcDir, path)) : 'other';
      const rules: FileRules = {
        owner: pkg,
        policy,
        banNodeBuiltins:
          pkg.kind === 'engine'
            ? policy?.runtime !== 'node'
            : pkg.kind === 'module' && (part === 'shared' || part === 'client' || part === 'editor'),
        deterministic:
          pkg.kind === 'engine'
            ? (policy?.deterministic ?? false)
            : pkg.kind === 'module' && (part === 'shared' || part === 'server'),
      };
      const source = readFileSync(path, 'utf8');
      for (const { specifier, line } of findImports(source)) {
        if (specifier.startsWith('.')) {
          const target = resolve(dirname(path), specifier);
          if (target !== pkg.dir && !target.startsWith(pkg.dir + sep)) {
            violations.push({
              code: 'TWB005',
              file,
              line,
              message: `Relative import '${specifier}' reaches outside package '${pkg.name}'.`,
              fix: 'Import the other package by its name (for example @flagstone-engine/schema) so the dependency rules apply.',
            });
          }
          continue;
        }
        checkTarget(rules, specifier, file, line, 'import');
      }
      if (rules.deterministic) {
        const code = blankSource(source).withoutCommentsAndStrings;
        for (const api of NONDETERMINISTIC_APIS) {
          const global = new RegExp(api.pattern.source, 'g');
          for (const match of code.matchAll(global)) {
            violations.push({
              code: 'TWB006',
              file,
              line: lineAt(code, match.index),
              message: `'${api.name}' makes simulation code nondeterministic.`,
              fix: `Use ${api.instead} instead.`,
            });
          }
        }
      }
    }
  }
  return violations.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.code.localeCompare(b.code));
}

function allowedList(owner: WorkspacePackage, policy: EnginePackagePolicy | undefined): string {
  if (owner.kind === 'module') return `${MODULE_MAY_IMPORT.join(', ')} and other modules`;
  const list = policy?.mayImport ?? [];
  return list.length === 0 ? 'no other engine packages' : list.join(', ');
}

/** Formats a violation as one human-readable line. */
export function formatViolation(v: Violation): string {
  const where = v.line > 0 ? `${v.file}:${v.line}` : v.file;
  return `${v.code} ${where}\n  ${v.message}\n  Fix: ${v.fix}`;
}
