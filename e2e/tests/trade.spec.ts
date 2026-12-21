import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';

/**
 * Public #22 and #36: B asks A to trade, A answers by asking back with T.
 * The trade window opens in the middle of the screen, above the corner
 * docks, and A's "Trade requests" line for B goes away. Runs on the editor
 * tests' server (its own copy of the starter), like the building test.
 */
const root = join(import.meta.dirname, '../..');
test.use({ baseURL: 'http://127.0.0.1:5198' });
const cli = (...args: string[]): unknown =>
  JSON.parse(
    execFileSync('node', ['packages/cli/dist/bin.js', ...args, '--dir', 'e2e/.tmp/editor-game', '--json'], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }),
  );
const app = (page: Page) => page.locator('#app');

test('asking back with T opens the trade window above the corner docks and clears the request line', async ({
  browser,
}) => {
  const context = await browser.newContext();
  const a = await context.newPage();
  const b = await context.newPage();
  const errors: string[] = [];
  for (const p of [a, b]) p.on('pageerror', (e) => errors.push(e.message));
  await a.goto('/?name=tradera');
  await b.goto('/?name=traderb');
  for (const p of [a, b]) await expect(app(p)).toHaveAttribute('data-state', 'playing', { timeout: 30_000 });
  // Side by side in the open north-east of town.
  expect(cli('admin', 'teleport', 'tradera', '26', '2')).toMatchObject({ ok: true });
  expect(cli('admin', 'teleport', 'traderb', '27', '2')).toMatchObject({ ok: true });
  await expect(app(a)).toHaveAttribute('data-self', '26,2');
  await expect(app(b)).toHaveAttribute('data-self', '27,2');

  // B asks; A sees the request.
  await b.keyboard.press('KeyT');
  const request = a.locator('[data-trade-request]');
  await expect(request).toHaveCount(1, { timeout: 5_000 });

  // A asks back, which accepts: the window opens and the request line goes (#22).
  await a.keyboard.press('KeyT');
  const window = a.locator('[data-panel="trade:window"]');
  await expect(window).toBeVisible({ timeout: 5_000 });
  await expect(request).toHaveCount(0);
  await expect(a.locator('[data-panel="trade:requests"]')).toBeHidden();

  // The centre dock paints above every corner dock, whichever was made first (#36).
  const order = await a.evaluate(() => {
    const z = (el: Element) => Number.parseInt(getComputedStyle(el).zIndex, 10) || 0;
    const center = document.querySelector('.tw-dock-center');
    const corners = [...document.querySelectorAll('.tw-dock:not(.tw-dock-center)')];
    return { center: center === null ? -1 : z(center), corners: Math.max(...corners.map(z)) };
  });
  expect(order.center).toBeGreaterThan(order.corners);
  expect(errors).toEqual([]);
  await context.close();
});
