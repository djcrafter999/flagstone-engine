import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { checkRepo } from '../src/check.ts';
import { findImports } from '../src/scan.ts';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const cliPath = join(repoRoot, 'tools/boundaries/src/cli.ts');
const temps: string[] = [];

function tempRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'tw-boundaries-'));
  temps.push(dir);
  return dir;
}

function write(root: string, path: string, content: string): void {
  const full = join(root, path);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
}

function pkg(root: string, folder: string, id: string, name: string, deps: Record<string, string> = {}): void {
  write(root, `${folder}/${id}/package.json`, JSON.stringify({ name, dependencies: deps }));
  write(root, `${folder}/${id}/src/index.ts`, 'export const x = 1;\n');
}

function engine(root: string, id: string, deps: Record<string, string> = {}): void {
  pkg(root, 'packages', id, `@flagstone-engine/${id}`, deps);
}

/** Copies the real repository's package manifests and sources, without node_modules or dist. */
function copyOfRealRepo(): string {
  const root = tempRepo();
  for (const folder of ['packages', 'modules', 'tools']) {
    if (!existsSync(join(repoRoot, folder))) continue;
    cpSync(join(repoRoot, folder), join(root, folder), {
      recursive: true,
      filter: (src) => !/[\\/](node_modules|dist|\.tmp)([\\/]|$)/.test(src),
    });
  }
  return root;
}

function runCli(root: string): { status: number | null; stdout: string } {
  const result = spawnSync(process.execPath, [cliPath, root, '--json'], { encoding: 'utf8' });
  return { status: result.status, stdout: result.stdout };
}

afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('the real repository', () => {
  it('has no boundary violations', () => {
    expect(checkRepo(repoRoot)).toEqual([]);
  });

  it('fails lint when sim imports server (M0 acceptance)', () => {
    const root = copyOfRealRepo();
    write(
      root,
      'packages/sim/src/index.ts',
      "import { packageName as server } from '@flagstone-engine/server';\nexport const packageName = server;\n",
    );
    const { status, stdout } = runCli(root);
    expect(status).toBe(1);
    const report = JSON.parse(stdout) as { ok: boolean; violations: { code: string; file: string; line: number }[] };
    expect(report.ok).toBe(false);
    expect(report.violations).toContainEqual(
      expect.objectContaining({ code: 'TWB001', file: 'packages/sim/src/index.ts', line: 1 }),
    );
  });

  it('passes lint on an unmodified copy', () => {
    expect(runCli(copyOfRealRepo()).status).toBe(0);
  });
});

describe('dependency rules', () => {
  it('allows imports the policy lists', () => {
    const root = tempRepo();
    engine(root, 'schema');
    engine(root, 'protocol');
    write(root, 'packages/protocol/src/index.ts', "import { x } from '@flagstone-engine/schema';\nexport { x };\n");
    expect(checkRepo(root)).toEqual([]);
  });

  it('rejects an upward import with TWB001, including type-only and dynamic imports', () => {
    const root = tempRepo();
    engine(root, 'sim');
    engine(root, 'client');
    write(
      root,
      'packages/sim/src/a.ts',
      "import type { X } from '@flagstone-engine/client';\nexport const load = () => import('@flagstone-engine/client/sub');\n",
    );
    const codes = checkRepo(root).map((v) => [v.code, v.line]);
    expect(codes).toEqual([
      ['TWB001', 1],
      ['TWB001', 2],
    ]);
  });

  it('rejects an engine package importing a module with TWB002', () => {
    const root = tempRepo();
    engine(root, 'server');
    pkg(root, 'modules', 'stats', '@flagstone-engine/module-stats');
    write(root, 'packages/server/src/index.ts', "import { x } from '@flagstone-engine/module-stats';\nexport { x };\n");
    expect(checkRepo(root).map((v) => v.code)).toEqual(['TWB002']);
  });

  it('lets modules import allowed engine packages and other modules', () => {
    const root = tempRepo();
    engine(root, 'sim');
    engine(root, 'server');
    engine(root, 'cli');
    pkg(root, 'modules', 'stats', '@flagstone-engine/module-stats');
    pkg(root, 'modules', 'combat', '@flagstone-engine/module-combat');
    write(
      root,
      'modules/combat/src/server.ts',
      "import { x } from '@flagstone-engine/module-stats';\nimport { x as y } from '@flagstone-engine/server';\nimport { readFileSync } from 'node:fs';\nexport { x, y, readFileSync };\n",
    );
    write(root, 'modules/combat/src/shared.ts', "import { x } from '@flagstone-engine/cli';\nexport { x };\n");
    expect(checkRepo(root).map((v) => [v.code, v.file])).toEqual([['TWB001', 'modules/combat/src/shared.ts']]);
  });

  it('rejects forbidden dependencies declared in package.json with TWB007', () => {
    const root = tempRepo();
    engine(root, 'server');
    engine(root, 'sim', { '@flagstone-engine/server': 'workspace:*', '@types/node': '*' });
    engine(root, 'client', { 'better-sqlite3': '*' });
    expect(checkRepo(root).map((v) => [v.code, v.file])).toEqual([
      ['TWB007', 'packages/client/package.json'],
      ['TWB007', 'packages/sim/package.json'],
      ['TWB007', 'packages/sim/package.json'],
    ]);
  });

  it('reports an engine package missing from the policy with TWB008', () => {
    const root = tempRepo();
    engine(root, 'mystery');
    expect(checkRepo(root).map((v) => v.code)).toEqual(['TWB008']);
  });
});

describe('runtime rules', () => {
  it('rejects Node built-ins in iso and browser packages with TWB003', () => {
    const root = tempRepo();
    engine(root, 'schema');
    engine(root, 'ui');
    engine(root, 'server');
    write(root, 'packages/schema/src/index.ts', "import { readFileSync } from 'node:fs';\nexport { readFileSync };\n");
    write(root, 'packages/ui/src/index.ts', "import path from 'path';\nexport { path };\n");
    write(root, 'packages/server/src/index.ts', "import { readFileSync } from 'node:fs';\nexport { readFileSync };\n");
    expect(checkRepo(root).map((v) => [v.code, v.file])).toEqual([
      ['TWB003', 'packages/schema/src/index.ts'],
      ['TWB003', 'packages/ui/src/index.ts'],
    ]);
  });

  it('confines pixi.js and SQLite drivers with TWB004', () => {
    const root = tempRepo();
    for (const id of ['client', 'renderer-pixi', 'server', 'bots']) engine(root, id);
    write(root, 'packages/client/src/index.ts', "import { Application } from 'pixi.js';\nexport { Application };\n");
    write(
      root,
      'packages/renderer-pixi/src/index.ts',
      "import { Application } from 'pixi.js';\nexport { Application };\n",
    );
    write(
      root,
      'packages/server/src/index.ts',
      "import { DatabaseSync } from 'node:sqlite';\nexport { DatabaseSync };\n",
    );
    write(root, 'packages/bots/src/index.ts', "import Database from 'better-sqlite3';\nexport { Database };\n");
    expect(checkRepo(root).map((v) => [v.code, v.file])).toEqual([
      ['TWB004', 'packages/bots/src/index.ts'],
      ['TWB004', 'packages/client/src/index.ts'],
    ]);
  });

  it('rejects relative imports that leave the package with TWB005', () => {
    const root = tempRepo();
    engine(root, 'sim');
    engine(root, 'server');
    write(root, 'packages/sim/src/index.ts', "import { x } from '../../server/src/index.ts';\nexport { x };\n");
    write(root, 'packages/sim/src/b.ts', "import { x } from './index.ts';\nexport { x };\n");
    expect(checkRepo(root).map((v) => [v.code, v.file])).toEqual([['TWB005', 'packages/sim/src/index.ts']]);
  });
});

describe('determinism rule', () => {
  it('rejects wall clock, timers and ambient randomness in sim with TWB006', () => {
    const root = tempRepo();
    engine(root, 'sim');
    write(
      root,
      'packages/sim/src/index.ts',
      [
        'export const a = Math.random();',
        'export const b = Date.now();',
        'export const c = new Date();',
        'export const d = performance.now();',
        'setTimeout(() => {}, 1);',
        'export const e = crypto.randomUUID();',
        '// Math.random() in a comment is fine',
        "export const f = 'Date.now() in a string is fine';",
        '',
      ].join('\n'),
    );
    expect(checkRepo(root).map((v) => [v.code, v.line])).toEqual([
      ['TWB006', 1],
      ['TWB006', 2],
      ['TWB006', 3],
      ['TWB006', 4],
      ['TWB006', 5],
      ['TWB006', 6],
    ]);
  });

  it('applies to module shared and server parts but not client parts or other packages', () => {
    const root = tempRepo();
    engine(root, 'server');
    pkg(root, 'modules', 'npc', '@flagstone-engine/module-npc');
    write(root, 'packages/server/src/index.ts', 'export const t = Date.now();\n');
    write(root, 'modules/npc/src/shared.ts', 'export const r = Math.random();\n');
    write(root, 'modules/npc/src/server/brain.ts', 'export const r = Math.random();\n');
    write(root, 'modules/npc/src/client.ts', 'export const t = performance.now();\n');
    expect(checkRepo(root).map((v) => [v.code, v.file])).toEqual([
      ['TWB006', 'modules/npc/src/server/brain.ts'],
      ['TWB006', 'modules/npc/src/shared.ts'],
    ]);
  });
});

describe('findImports', () => {
  it('finds multi-line, side-effect and re-export imports and skips comments', () => {
    const source = [
      "import 'side-effect';",
      'import {',
      '  a,',
      '  b,',
      "} from 'multi';",
      "export * from 'reexport';",
      "// import nope from 'commented';",
      "const s = require('cjs');",
      '',
    ].join('\n');
    expect(findImports(source)).toEqual([
      { specifier: 'side-effect', line: 1 },
      { specifier: 'multi', line: 2 },
      { specifier: 'reexport', line: 6 },
      { specifier: 'cjs', line: 8 },
    ]);
  });
});
