import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startGame } from '@flagstone-engine/testkit';
import { afterAll, describe, expect, it } from 'vitest';
import { runCli } from '../src/index.ts';
import { enableInConfig } from '../src/module-command.ts';

const here = dirname(fileURLToPath(import.meta.url));
const starter = join(here, '../../../examples/starter');
// Inside the package so the scaffold's imports of @flagstone-engine/* resolve through cli's node_modules.
// Own folder: test files run in parallel and afterAll removes only this one (#63).
const tmp = join(here, '.tmp', 'module');
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

/** The starter's maps and art with a config that enables no module. */
function bareGame(): string {
  mkdirSync(tmp, { recursive: true });
  const dir = join(mkdtempSync(join(tmp, 'module-')), 'g');
  cpSync(starter, dir, {
    recursive: true,
    filter: (src) => !['data', 'node_modules', 'tests', 'package.json'].some((x) => src.startsWith(join(starter, x))),
  });
  writeFileSync(
    join(dir, 'flagstone.config.ts'),
    [
      "import { defineGame } from '@flagstone-engine/schema';",
      '',
      'export default defineGame({',
      "  id: 'starter',",
      "  name: 'Starter',",
      '  tileSize: 32,',
      "  startMap: 'starter:town',",
      '  startPosition: { x: 12, y: 9 },',
      "  player: { sprite: 'starter:character' },",
      '});',
      '',
    ].join('\n'),
  );
  return dir;
}

async function run(args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const result = await runCli(args, { out: (t) => out.push(t), err: (t) => err.push(t) });
  return { code: result.code, out: out.join(''), err: err.join('') };
}

describe('flagstone module new', () => {
  it('scaffolds a module the game loads, whose example intent works', async () => {
    const dir = bareGame();
    const r = await run(['module', 'new', 'quest-log', '--dir', dir, '--json']);
    expect(r.code).toBe(0);
    for (const f of ['shared.ts', 'server.ts', 'client.ts', 'quest-log.test.ts', 'README.md'])
      expect(existsSync(join(dir, 'modules/quest-log', f))).toBe(true);
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { imports: Record<string, unknown> };
    expect(pkg.imports['#quest-log']).toEqual({
      browser: './modules/quest-log/client.ts',
      default: './modules/quest-log/server.ts',
    });
    expect(readFileSync(join(dir, 'flagstone.config.ts'), 'utf8')).toContain('modules: [[questLog, {}]]');

    const world = await startGame(dir);
    try {
      const alice = await world.bot('alice');
      expect(await alice.intent('quest-log:ping', {})).toEqual({ ok: true });
      await world.advance({ ticks: 1 });
      expect(alice.events().find((e) => e.name === 'quest-log:pinged')?.data).toEqual({ text: 'Hello' });
    } finally {
      world.close();
    }

    const docs = await run(['docs', 'module', 'quest-log', '--dir', dir]);
    expect(docs.out).toContain('greeting: string, default "Hello"');
    const again = await run(['module', 'new', 'quest-log', '--dir', dir, '--json']);
    expect(again.code).toBe(1);
    expect(again.out).toContain('TWC036');
  }, 30_000);

  it('adds the module at the end of an existing modules list, after a kit spread', () => {
    const config = [
      "import { kitRpg } from '@flagstone-engine/kit-rpg';",
      "import { defineGame } from '@flagstone-engine/schema';",
      '',
      'export default defineGame({',
      "  id: 'g',",
      '  modules: [',
      '    ...kitRpg({',
      '      combat: { swingMs: 1500 },',
      '    }),',
      '  ],',
      '});',
      '',
    ].join('\n');
    const next = enableInConfig(config, 'bounties');
    expect(next).toContain(
      "import { defineGame } from '@flagstone-engine/schema';\nimport { bounties } from '#bounties';",
    );
    expect(next).toMatch(/ {4}\}\),\n {4}\[bounties, \{\}\],?\n {2}\],/);
    expect(enableInConfig(next ?? '', 'bounties')).toBe(next);
  });

  it('rejects bad IDs', async () => {
    const r = await run(['module', 'new', 'Bad', '--dir', bareGame(), '--json']);
    expect(r.code).toBe(1);
    expect(r.out).toContain('TWC005');
  });
});
