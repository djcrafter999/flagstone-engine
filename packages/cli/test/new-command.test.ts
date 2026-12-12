import { existsSync, lstatSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startGame } from '@flagstone-engine/testkit';
import { describe, expect, it } from 'vitest';
import { runCli } from '../src/index.ts';
import { gameIdOf } from '../src/new-command.ts';

const KIT_FILES = [
  '.github/workflows/ci.yml',
  '.claude/settings.json',
  '.nvmrc',
  '.gitignore',
  'docs/design.md',
  'CREDITS.md',
  'art-source/README.md',
];

async function run(args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const result = await runCli(args, { out: (t) => out.push(t), err: (t) => err.push(t) });
  return { code: result.code, out: out.join(''), err: err.join('') };
}

describe('flagstone new', () => {
  it('creates a game outside the engine that validates and runs', async () => {
    const dir = join(mkdtempSync(join(tmpdir(), 'tw-new-')), 'Dark Woods');
    const r = await run(['new', dir, '--json']);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out)).toMatchObject({ id: 'dark_woods', name: 'Dark Woods', missing: [] });
    const config = readFileSync(join(dir, 'flagstone.config.ts'), 'utf8');
    expect(config).toContain("id: 'dark_woods'");
    expect(config).toContain("name: 'Dark Woods'");
    expect(readFileSync(join(dir, 'content/npcs/rat.json'), 'utf8')).toContain('dark_woods:rat');
    expect(readFileSync(join(dir, 'scripts/potions.ts'), 'utf8')).toContain("'dark_woods:drink_potion'");
    expect(readFileSync(join(dir, 'content/dialogues/elder.json'), 'utf8')).toContain('dark_woods:rat_tails');
    expect(readFileSync(join(dir, 'flagstone.config.ts'), 'utf8')).toContain('kitRpg(');
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { dependencies: Record<string, string> };
    expect(pkg.dependencies['@flagstone-engine/npc']).toMatch(/^link:.*modules[\\/]npc$/);
    expect(lstatSync(join(dir, 'node_modules/@flagstone-engine/sim')).isSymbolicLink()).toBe(true);
    expect(existsSync(join(dir, 'data'))).toBe(false);
    // The guides, with the game's ID and title.
    expect(readFileSync(join(dir, 'AUTHORING.md'), 'utf8')).toContain('# Making Dark Woods');
    expect(readFileSync(join(dir, 'CLAUDE.md'), 'utf8')).toContain('IDs are `dark_woods:<name>`');
    // The project kit: CI, Claude Code settings, design notes, credits, a place for art packs.
    for (const file of KIT_FILES) expect(existsSync(join(dir, file)), file).toBe(true);
    expect(readFileSync(join(dir, 'docs/design.md'), 'utf8')).toContain('# Dark Woods: design');
    expect(readFileSync(join(dir, '.gitignore'), 'utf8')).toContain('art-source/*\n!art-source/README.md');
    expect(readFileSync(join(dir, '.github/workflows/ci.yml'), 'utf8')).toContain('npx flagstone test');
    const settings = JSON.parse(readFileSync(join(dir, '.claude/settings.json'), 'utf8')) as {
      hooks: { SessionStart: unknown[] };
    };
    expect(settings.hooks.SessionStart).toHaveLength(1);
    expect(readFileSync(join(dir, 'CLAUDE.md'), 'utf8')).toContain('djcrafter999/flagstone-engine');
    // `npx flagstone` runs this engine's CLI.
    const launcher = readFileSync(join(dir, 'node_modules/.bin/flagstone'), 'utf8');
    expect(launcher).toContain('packages/cli/dist/bin.js');
    expect(lstatSync(join(dir, 'node_modules/.bin/flagstone')).mode & 0o111).not.toBe(0);

    const validate = await run(['validate', dir, '--json']);
    expect(JSON.parse(validate.out)).toMatchObject({ ok: true, errors: 0, warnings: 0 });
    const world = await startGame(dir);
    try {
      const bot = await world.bot('alice');
      expect(bot.mapId()).toBe('dark_woods:town');
    } finally {
      world.close();
    }
  }, 30_000);

  it('refuses a folder that is not empty', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tw-new-'));
    writeFileSync(join(dir, 'x.txt'), 'x');
    const r = await run(['new', dir, '--json']);
    expect(r.code).toBe(1);
    expect(r.out).toContain('TWC037');
  });

  it('derives game IDs from folder names', () => {
    expect(gameIdOf('My Cool-Game!')).toBe('my_cool-game');
    expect(gameIdOf('42')).toBe('game');
  });
});
