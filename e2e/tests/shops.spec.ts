import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';

/**
 * A shop that only buys has no "For sale" heading, "Sell all" sells a
 * whole stack and "Buy 10" buys ten. Runs on the editor tests' server (its
 * own copy of the starter), like the trade test.
 */
const root = join(import.meta.dirname, '../..');
const game = 'e2e/.tmp/editor-game';
test.use({ baseURL: 'http://127.0.0.1:5198' });
const cli = (...args: string[]): { ok: boolean } => {
  try {
    return JSON.parse(
      execFileSync('node', ['packages/cli/dist/bin.js', ...args, '--dir', game, '--json'], {
        cwd: root,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }),
    );
  } catch {
    return { ok: false };
  }
};

test('the shop window leaves out an empty stock, sells whole stacks and buys ten at once', async ({ page }) => {
  // Two shops of the test's own; the dev server picks them up.
  const shop = (name: string, content: object) =>
    writeFileSync(join(root, game, `content/shops/${name}.json`), JSON.stringify(content));
  shop('pawn', { name: 'Pawn', stock: [], buys: 'all' });
  shop('sundries', {
    name: 'Sundries',
    stock: [
      { item: 'starter:plank', price: 1 },
      { item: 'starter:potion', price: 1, count: 4 },
      { item: 'starter:leather_cap', price: 1 },
    ],
    buys: 'none',
  });
  await expect.poll(() => cli('admin', 'shops:stock', 'starter:sundries').ok, { timeout: 10_000 }).toBe(true);

  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/?name=seller');
  await expect(page.locator('#app')).toHaveAttribute('data-state', 'playing', { timeout: 30_000 });
  expect(cli('admin', 'inventory:give', 'seller', 'starter:lurker_fang', '7').ok).toBe(true);

  // A shop without stock: no heading for it. A stack of 7 sells one, then all the rest.
  expect(cli('admin', 'shops:open', 'seller', 'starter:pawn').ok).toBe(true);
  const window = page.locator('[data-panel="shops:window"]');
  await expect(window).toContainText('Pawn');
  await expect(window).not.toContainText('For sale');
  const fangs = window.locator('[data-sell][data-item="starter:lurker_fang"]');
  const money = async () => Number(await window.locator('[data-shop-currency]').getAttribute('data-shop-currency'));
  const start = await money();
  await expect(fangs).toContainText('x7: 4 each');
  await fangs.getByRole('button', { name: 'Sell', exact: true }).click();
  await expect(fangs).toContainText('x6');
  await fangs.getByRole('button', { name: 'Sell all' }).click();
  await expect(fangs).toHaveCount(0);
  await expect.poll(money).toBe(start + 7 * 4);
  await expect(window.locator('[data-buy-back="0"]')).toContainText('x6: 24');

  // Ten planks at once; four potions, as only four are left; a cap does not stack.
  expect(cli('admin', 'shops:open', 'seller', 'starter:sundries').ok).toBe(true);
  await expect(window).toContainText('For sale');
  const rich = await money();
  expect(rich).toBeGreaterThanOrEqual(14);
  await window.locator('[data-stock="0"]').getByRole('button', { name: 'Buy 10' }).click();
  await expect.poll(money).toBe(rich - 10);
  await window.locator('[data-stock="1"]').getByRole('button', { name: 'Buy 4' }).click();
  await expect.poll(money).toBe(rich - 14);
  await expect(window.locator('[data-stock="1"]').getByRole('button')).toHaveCount(1);
  await expect(window.locator('[data-stock="1"]').getByRole('button')).toBeDisabled();
  await expect(window.locator('[data-stock="2"]').getByRole('button')).toHaveCount(1);
  expect(errors).toEqual([]);
});
