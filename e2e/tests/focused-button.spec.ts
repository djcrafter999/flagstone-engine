import { expect, type Page, test } from '@playwright/test';
import { ownGame } from '../scripts/own-game.ts';

/**
 * Enter and Space press the button or link that has the keyboard focus,
 * also when a module binds them (chat binds Enter; this copy of the starter
 * has a module that binds Space). A button the player clicked does not count.
 */
const game = ownGame('focused-button', 5150, '--bind-space');
const app = (page: Page) => page.locator('#app');

test('Enter and Space press the focused button and leave the bindings alone', async ({ page }) => {
  await page.goto(`${game.url()}/?name=ada`);
  await expect(app(page)).toHaveAttribute('data-state', 'playing', { timeout: 30_000 });
  const body = page.locator('body');
  const chat = page.locator('.tw-chat-input');
  const bag = page.locator('[data-panel="inventory:bag"]');
  const close = bag.getByTitle('Close');

  for (const key of ['Enter', 'Space', 'NumpadEnter']) {
    await page.keyboard.press('KeyI');
    await expect(bag).toBeVisible();
    await close.focus();
    await page.keyboard.press(key);
    await expect(bag, `${key} presses the x`).toBeHidden();
    await expect(chat).not.toBeFocused();
  }
  await expect(body).not.toHaveAttribute('data-space');

  // A link: browsers press it with Enter only, so Space is the client's doing.
  await page.evaluate(() => {
    const link = document.createElement('a');
    link.id = 'link';
    link.href = '#';
    link.textContent = 'link';
    link.addEventListener('click', (e) => {
      e.preventDefault();
      link.dataset.clicks = String(Number(link.dataset.clicks ?? 0) + 1);
    });
    document.querySelector('.tw-panels')?.append(link);
  });
  const link = page.locator('#link');
  await link.focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Space');
  await expect(link).toHaveAttribute('data-clicks', '2');
  await expect(body).not.toHaveAttribute('data-space');

  // Other keys go on reaching the game from a focused button.
  await page.keyboard.press('KeyI');
  await expect(bag).toBeVisible();
  await close.focus();
  await page.keyboard.press('KeyI');
  await expect(bag).toBeHidden();

  // The bag gave the focus back to the link it was opened from.
  await expect(link).toBeFocused();

  // With nothing focused the bindings run.
  await link.evaluate((el) => el.blur());
  await page.keyboard.press('Space');
  await expect(body).toHaveAttribute('data-space', '1');

  // After a mouse click the button keeps the focus, and the keys stay the game's.
  const tab = page.getByRole('button', { name: 'Local', exact: true });
  await tab.click();
  await expect(tab).toBeFocused();
  await page.keyboard.press('Space');
  await expect(body).toHaveAttribute('data-space', '2');
  await page.keyboard.press('Enter');
  await expect(chat).toBeFocused();
});

test("a module opens another module's window", async ({ page }) => {
  await page.goto(`${game.url()}/?name=opener`);
  await expect(app(page)).toHaveAttribute('data-state', 'playing', { timeout: 30_000 });
  const log = page.locator('[data-panel="quests:log"]');
  await expect(log).toBeHidden();
  await page.keyboard.press('F8');
  await expect(log).toBeVisible();
  // A HUD element is no window.
  await expect(page.locator('body')).toHaveAttribute('data-opened', 'true,false');
});
