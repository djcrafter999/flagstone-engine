import { expect, type Page, test } from '@playwright/test';
import { ownGame } from '../scripts/own-game.ts';

// A server of its own: a retry starts without the quest of the attempt before, and no rat or other
// character gets in the way. It also triples the time limit: on a slow 2-core CI runner, where the
// steps take several times longer than here, the 60 s of other tests ran out at the trader.
const game = ownGame('quest', 5140, '--without-rats');

const app = (page: Page) => page.locator('#app');
/** How long a page may take to load on a busy 2-core CI runner. */
const PAGE_LOAD = { timeout: 30_000 };

function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  return errors;
}

test('talking to the mayor gives a quest the tracker shows; the hotbar casts; the trader opens a shop', async ({
  page,
}) => {
  const errors = collectErrors(page);
  await page.goto(`${game.url()}/?name=smoke`);
  await expect(app(page)).toHaveAttribute('data-state', 'playing', PAGE_LOAD);
  // The mayor stands within a tile of (14, 8). Walk to (14, 9), then talk.
  const at = async () => ((await app(page).getAttribute('data-self')) ?? '').split(',').map(Number);
  for (let i = 0; i < 16 && (await at())[0] !== 14; i++) {
    const [x = 0] = await at();
    const key = x < 14 ? 'KeyD' : 'KeyA';
    await page.keyboard.down(key);
    await page.waitForTimeout(30);
    await page.keyboard.up(key);
    await page.waitForTimeout(400);
  }
  await page.keyboard.press('KeyE');
  const window = page.locator('[data-panel="dialogue:window"]');
  await expect(window).toBeVisible();
  await expect(window).toContainText('Mayor Hilde');
  await expect(window).toContainText('Welcome to town, smoke.');
  // A double click answers this question only, not also the one it leads to.
  await window.getByRole('button', { name: '1. I can help with rats.' }).dblclick();
  await expect(window).toContainText('Splendid! They live in the meadows');
  const tracker = page.locator('[data-panel="quests:tracker"]');
  await expect(tracker).toContainText('A Rat Problem');
  await expect(tracker).toContainText('Kill Rat 0/2');
  await window.getByRole('button', { name: '1. Goodbye' }).click();
  await expect(window).toBeHidden();
  await page.keyboard.press('KeyL');
  await expect(page.locator('[data-panel="quests:log"]')).toContainText('Mayor Hilde wants the meadow rats');
  // The hotbar holds the starting skills; 2 casts Mend, with a cast bar.
  const hotbar = page.locator('[data-panel="skills:hotbar"]');
  await expect(hotbar.locator('[data-slot="0"]')).toHaveAttribute('data-skill', 'starter:firebolt');
  await page.keyboard.press('Digit2');
  await expect(page.locator('[data-panel="skills:castbar"]')).toContainText('Mend');
  // Trader Bram stands at (10, 8): walk west until next to him (row 8 or 9), talk, open his shop.
  const besideTrader = async () => {
    const [x = 0, y = 0] = await at();
    return Math.max(Math.abs(x - 10), Math.abs(y - 8)) === 1;
  };
  for (let i = 0; i < 16 && !(await besideTrader()); i++) {
    const [x = 0] = await at();
    const key = x <= 10 ? 'KeyD' : 'KeyA';
    await page.keyboard.down(key);
    await page.waitForTimeout(30);
    await page.keyboard.up(key);
    await page.waitForTimeout(400);
  }
  expect(await besideTrader(), `next to the trader at (10, 8), not at ${(await at()).join(',')}`).toBe(true);
  await page.keyboard.press('KeyE');
  await expect(window).toContainText('Trader Bram');
  await window.getByRole('button', { name: '1. Show me your goods.' }).click();
  await expect(window).toBeHidden();
  const shop = page.locator('[data-panel="shops:window"]');
  await expect(shop).toContainText("Bram's Goods");
  await expect(shop.locator('[data-stock="0"]')).toContainText('Healing Potion: 8');
  if (process.env.TW_SHOT !== undefined) await page.screenshot({ path: process.env.TW_SHOT });
  // The development login first tries to register the existing account (409).
  expect(errors.filter((e) => !e.includes('409'))).toEqual([]);
});
