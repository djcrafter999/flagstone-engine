import { type ChildProcess, spawn } from 'node:child_process';
import { cpSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';

/**
 * In a game with parties and no stats, the member frames and the party
 * window show names, without a made-up level or an empty health bar. Runs a
 * small game of its own: the template's town with parties as the only module.
 */
const root = join(import.meta.dirname, '../..');
const template = join(root, 'examples/template');
const game = join(root, 'e2e/.tmp/parties-only-game');
const PORT = 5195;
const app = (page: Page) => page.locator('#app');
const health = () =>
  fetch(`http://127.0.0.1:${PORT}/health`).then(
    (r) => r.ok,
    () => false,
  );
test.use({ baseURL: `http://127.0.0.1:${PORT}` });

const CONFIG = `import { parties } from '@flagstone-engine/parties';
import { defineGame } from '@flagstone-engine/schema';

export default defineGame({
  id: 'mygame',
  name: 'Parties only',
  version: '0.1.0',
  tileSize: 32,
  startMap: 'mygame:town',
  startPosition: { x: 6, y: 9 },
  player: { sprite: 'mygame:character', speedMs: 200 },
  modules: [[parties, {}]],
});
`;

let server: ChildProcess;
test.beforeAll(async () => {
  rmSync(game, { recursive: true, force: true });
  mkdirSync(join(game, 'content/maps'), { recursive: true });
  for (const part of ['package.json', 'content/sprites', 'content/tilesets', 'content/maps/town'])
    cpSync(join(template, part), join(game, part), { recursive: true });
  // The town's people and doors belong to modules this game leaves out.
  writeFileSync(join(game, 'content/maps/town/entities.json'), '[]\n');
  writeFileSync(join(game, 'flagstone.config.ts'), CONFIG);
  symlinkSync(realpathSync(join(template, 'node_modules')), join(game, 'node_modules'), 'dir');
  server = spawn('node', ['packages/cli/dist/bin.js', 'dev', game, '--port', String(PORT), '--db', ':memory:'], {
    cwd: root,
    stdio: 'ignore',
  });
  await expect.poll(health, { timeout: 30_000 }).toBe(true);
});
test.afterAll(() => {
  server.kill('SIGTERM');
});

test('without stats, party members show no level and no health bar', async ({ browser }) => {
  const context = await browser.newContext();
  const [a, b] = [await context.newPage(), await context.newPage()];
  for (const [page, name] of [
    [a, 'ann'],
    [b, 'ben'],
  ] as const) {
    await page.goto(`/?name=${name}`);
    await expect(app(page)).toHaveAttribute('data-state', 'playing', { timeout: 30_000 });
  }
  await a.keyboard.press('KeyP');
  const party = a.locator('[data-panel="parties:window"]');
  await party.getByPlaceholder('Character name').fill('ben');
  await party.getByRole('button', { name: 'Invite' }).click();
  await b.locator('[data-party-invite]').getByRole('button', { name: 'Join' }).click();

  const frame = a.locator('[data-member="ben"]');
  await expect(frame).toHaveText('ben');
  // Only the name: no bar under it.
  await expect(frame.locator('> *')).toHaveCount(1);
  await expect(party).toContainText('★ ann');
  await expect(party).not.toContainText('Lv');
  await context.close();
});
