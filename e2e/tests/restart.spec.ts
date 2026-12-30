import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';

/**
 * A planned stop (SIGTERM, as every update sends) puts nobody out. The
 * page waits and comes back into the game when the server does, also with
 * another version of the game, and a page that loads while it is down can try again.
 */
const root = join(import.meta.dirname, '../..');
const app = (page: Page) => page.locator('#app');
const folder = () => `restart-game-${test.info().parallelIndex}`;
const port = () => 5160 + (test.info().parallelIndex % 10);
const url = () => `http://127.0.0.1:${port()}`;

let server: ChildProcess | undefined;
let data = '';

/** Starts the game on the test's database, which outlives each server. */
async function start(...options: string[]): Promise<void> {
  server = spawn(
    'node',
    ['e2e/scripts/editor-game.ts', String(port()), folder(), '--db', join(data, 'game.db'), ...options],
    { cwd: root, stdio: 'ignore' },
  );
  const up = () =>
    fetch(`${url()}/health`).then(
      (r) => r.ok,
      () => false,
    );
  await expect.poll(up, { timeout: 30_000 }).toBe(true);
}

async function stop(): Promise<void> {
  const running = server;
  server = undefined;
  if (running === undefined || running.exitCode !== null) return;
  const gone = new Promise((resolve) => running.once('exit', resolve));
  running.kill('SIGTERM');
  await gone;
}

/** Registers on the login page, makes a character and plays it. */
async function play(page: Page, name: string): Promise<void> {
  await page.goto(url());
  await page.getByRole('button', { name: 'New here?' }).click();
  await page.locator('input[name="username"]').fill(name);
  await page.locator('input[name="password"]').fill('correct horse');
  await page.getByRole('button', { name: 'Create account' }).click();
  await page.locator('input[name="character"]').fill(name);
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await page.getByRole('button', { name: 'Play' }).click();
  await expect(app(page)).toHaveAttribute('data-state', 'playing', { timeout: 30_000 });
}

/** Marks the page, to tell a reconnect from a reload. */
const mark = (page: Page) => page.evaluate(() => document.body.setAttribute('data-mark', ''));

test.beforeEach(async () => {
  // Every start bundles the game's modules, which takes several seconds.
  test.slow();
  data = mkdtempSync(join(tmpdir(), 'flagstone-restart-'));
  await start();
});
test.afterEach(async () => {
  await stop();
  rmSync(data, { recursive: true, force: true });
});

test('after a planned stop the page plays on by itself, and keys still walk', async ({ page }) => {
  await play(page, 'ada');
  await mark(page);
  await stop();
  await expect(app(page)).toHaveAttribute('data-state', 'connecting');
  await expect(page.locator('.tw-status')).toContainText('The server is restarting');
  // Keys pressed meanwhile go nowhere, and must not block the keys afterwards.
  await page.keyboard.press('KeyD');
  await start();
  await expect(app(page)).toHaveAttribute('data-state', 'playing', { timeout: 30_000 });
  await expect(page.locator('.tw-status')).toContainText('Playing as ada');
  await expect(page.locator('body')).toHaveAttribute('data-mark', '');

  const before = await app(page).getAttribute('data-self');
  await expect(async () => {
    await page.keyboard.press('KeyA');
    await page.keyboard.press('KeyS');
    expect(await app(page).getAttribute('data-self')).not.toBe(before);
  }).toPass({ timeout: 10_000 });
});

test('a server that comes back with an update loads the page again', async ({ page }) => {
  await play(page, 'ada');
  await mark(page);
  await expect(page.locator('.tw-chat-input')).toBeAttached();
  await stop();
  await start('--without-chat');
  await expect(page.locator('body')).not.toHaveAttribute('data-mark', '', { timeout: 30_000 });
  await page.getByRole('button', { name: 'Play' }).click();
  await expect(app(page)).toHaveAttribute('data-state', 'playing', { timeout: 30_000 });
  await expect(page.locator('.tw-chat-input')).not.toBeAttached();
});

test('"Back to characters" while the server is down says so and can be tried again', async ({ page }) => {
  await play(page, 'ada');
  execFileSync(
    'node',
    ['packages/cli/dist/bin.js', 'admin', 'kick', 'ada', 'tea', '--dir', `e2e/.tmp/${folder()}`, '--json'],
    { cwd: root, stdio: 'ignore' },
  );
  await expect(page.getByText('You were disconnected: tea.')).toBeVisible();
  await stop();
  await page.getByRole('button', { name: 'Back to characters' }).click();
  await expect(page.getByText('The game could not be loaded.')).toBeVisible();
  await start();
  await page.getByRole('button', { name: 'Try again' }).click();
  await page.getByRole('button', { name: 'Play' }).click();
  await expect(app(page)).toHaveAttribute('data-state', 'playing', { timeout: 30_000 });
});
