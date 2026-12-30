import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { cpSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import { PNG } from 'pngjs';

/**
 * A small game of its own, the template's town with the global chat channel
 * off and a module that draws effect layers.
 */
const root = join(import.meta.dirname, '../..');
const template = join(root, 'examples/template');
const game = join(root, 'e2e/.tmp/quiet-chat-game');
const PORT = 5194;
const app = (page: Page) => page.locator('#app');
const health = () =>
  fetch(`http://127.0.0.1:${PORT}/health`).then(
    (r) => r.ok,
    () => false,
  );
test.use({ baseURL: `http://127.0.0.1:${PORT}` });

const CONFIG = `import { chat } from '@flagstone-engine/chat';
import { defineGame } from '@flagstone-engine/schema';

export default defineGame({
  id: 'mygame',
  name: 'Quiet chat',
  version: '0.1.0',
  tileSize: 32,
  startMap: 'mygame:town',
  startPosition: { x: 6, y: 9 },
  player: { sprite: 'mygame:character', speedMs: 200 },
  modules: [[chat, { global: false }]],
});
`;

/** A sprite under a red square on two tiles: there from the start on one, a second and a half later on the other. */
const CLIENT = `import { defineClient } from '@flagstone-engine/client';
import { marksModule } from './shared.ts';

export const marks = defineClient(marksModule, (ctx) => {
  let started = 0;
  const sprite = (x: number) => ({ kind: 'sprite', sprite: 'mygame:character', frame: 0, x, y: 7.5 }) as const;
  ctx.effect({
    id: 'marks:under',
    slot: 'world',
    order: -20,
    draw: ({ nowMs }) => {
      started ||= nowMs;
      const late = nowMs - started > 1500;
      if (late) document.body.dataset.late = 'yes';
      return late ? [sprite(4.5), sprite(8.5)] : [sprite(4.5)];
    },
  });
  ctx.effect({
    id: 'marks:over',
    slot: 'world',
    order: -10,
    draw: () => [4, 8].map((x) => ({ kind: 'rect', x, y: 7, w: 1, h: 1, color: 0xff0000 }) as const),
  });
  return {};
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
  const cli = join(root, 'packages/cli/dist/bin.js');
  execFileSync('node', [cli, 'module', 'new', 'marks', '--dir', game]);
  writeFileSync(join(game, 'modules/marks/client.ts'), CLIENT);
  server = spawn('node', [cli, 'dev', game, '--port', String(PORT), '--db', ':memory:'], {
    cwd: root,
    stdio: 'ignore',
  });
  await expect.poll(health, { timeout: 30_000 }).toBe(true);
});
test.afterAll(() => {
  server.kill('SIGTERM');
});

test('without the global channel there is no Global tab and no /g in the help', async ({ page }) => {
  await page.goto('/?name=quiet');
  await expect(app(page)).toHaveAttribute('data-state', 'playing', { timeout: 30_000 });
  await expect(page.locator('.tw-chat-tabs button')).toHaveText(['All', 'Local', 'Whisper']);
  await page.locator('.tw-chat-input').fill('/help');
  await page.keyboard.press('Enter');
  await expect(page.locator('.tw-chat-log')).toContainText('/l text (local)');
  await expect(page.locator('.tw-chat-log')).not.toContainText('/g text');
});

test('effect layers draw in order, also when a sprite appears late', async ({ page }) => {
  await page.goto('/?name=marks');
  await expect(app(page)).toHaveAttribute('data-state', 'playing', { timeout: 30_000 });
  await expect(page.locator('body')).toHaveAttribute('data-late', 'yes');
  // Two tiles of plain red (32 px each at this window size), and nothing of the sprites under them.
  const red = async (): Promise<number> => {
    const png = PNG.sync.read(await page.locator('#app > canvas').screenshot());
    let n = 0;
    for (let i = 0; i < png.data.length; i += 4)
      if ((png.data[i] ?? 0) > 250 && (png.data[i + 1] ?? 0) < 5 && (png.data[i + 2] ?? 0) < 5) n++;
    return n;
  };
  await expect.poll(red).toBeGreaterThan(2 * 32 ** 2 * 0.98);
});
