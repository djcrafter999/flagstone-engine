import { expect, type Locator, type Page, test } from '@playwright/test';
import { ownGame } from '../scripts/own-game.ts';

/** Where the keyboard focus goes as windows open, redraw and close, and number keys in a conversation. */
const game = ownGame('focus', 5130);
const app = (page: Page) => page.locator('#app');
const win = (page: Page, id: string) => page.locator(`.tw-window[data-panel="${id}"]`);
const mana = (page: Page) => page.locator('[data-stat="mana"]').getAttribute('data-value');

const play = async (page: Page, name: string): Promise<void> => {
  await page.goto(`${game.url()}/?name=${name}`);
  await expect(app(page)).toHaveAttribute('data-state', 'playing', { timeout: 30_000 });
};
/** Presses Tab until `text` in `scope` has the focus; how many it took. */
const tabTo = async (page: Page, scope: string, text: string): Promise<number> => {
  const target = page.locator(scope).getByRole('button', { name: text, exact: true });
  for (let n = 1; n <= 20; n++) {
    await page.keyboard.press('Tab');
    if (await target.evaluate((el) => el === document.activeElement)) return n;
  }
  throw new Error(`Tab does not reach ${text}`);
};

test('a window takes the focus, walking keys still work, and closing gives it back', async ({ page }) => {
  await play(page, 'opener');
  await page.keyboard.press('KeyI');
  const bag = win(page, 'inventory:bag');
  await expect(bag).toBeFocused();
  const before = await app(page).getAttribute('data-self');
  await page.keyboard.press('KeyS');
  await expect.poll(() => app(page).getAttribute('data-self')).not.toBe(before);
  await expect(bag).toBeFocused();
  // The next window gives the focus back to this one, and the last to the game.
  await page.keyboard.press('KeyP');
  await expect(win(page, 'parties:window')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(bag).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(bag.getByTitle('Close')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(bag).toBeHidden();
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);

  // Enter on an opened window is still the chat's, and typing keeps the focus.
  await page.keyboard.press('KeyI');
  await page.keyboard.press('Enter');
  const chat = page.locator('.tw-chat-input');
  await expect(chat).toBeFocused();
  game.cli('admin', 'shops:open', 'opener', 'starter:general');
  await expect(win(page, 'shops:window')).toBeVisible();
  await expect(chat).toBeFocused();
});

test('a purchase keeps the focus on the same button', async ({ page }) => {
  await play(page, 'buyer');
  game.cli('admin', 'inventory:give', 'buyer', 'starter:lurker_fang', '2');
  game.cli('admin', 'shops:open', 'buyer', 'starter:general');
  const shop = win(page, 'shops:window');
  await expect(shop).toBeFocused();
  const sell = '[data-sell][data-item="starter:lurker_fang"]';
  const count = () => shop.locator(sell).textContent();
  await expect.poll(count).toContain('x2');
  await tabTo(page, sell, 'Sell');
  // Held down, Enter sells one.
  await page.keyboard.down('Enter');
  await page.keyboard.down('Enter');
  await page.keyboard.down('Enter');
  await page.keyboard.up('Enter');
  await expect.poll(count).not.toContain('x2');
  await expect(shop.locator(sell)).toBeVisible();
  await expect(shop.locator(sell).getByRole('button', { name: 'Sell', exact: true })).toBeFocused();
  // The last one takes its row with it: the window has the focus then, not the next row's button.
  await page.keyboard.press('Enter');
  await expect(shop.locator(sell)).toHaveCount(0);
  await expect(shop).toBeFocused();
  expect(await tabTo(page, '[data-panel="shops:window"] [data-stock="0"]', 'Buy')).toBe(2);

  // After a click with the mouse Enter is still the chat's.
  const money = () => shop.locator('[data-shop-currency]').getAttribute('data-shop-currency');
  const had = await money();
  await shop.locator('[data-buy-back="0"]').getByRole('button').click();
  await expect.poll(money).not.toBe(had);
  await expect(shop).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('.tw-chat-input')).toBeFocused();
});

test('1 to 9 answer in a conversation, one page per press, and cast nothing', async ({ page }) => {
  await play(page, 'talker');
  const [x = 0, y = 0] = ((await app(page).getAttribute('data-self')) ?? '').split(',').map(Number);
  game.cli('admin', 'npc:spawn', 'starter:guildmaster', String(x), String(y - 1));
  const talk = win(page, 'dialogue:window');
  const text = talk.locator('[data-dialogue-text]');
  await expect(async () => {
    await page.keyboard.press('KeyE');
    await expect(text).toContainText('Welcome to the guild hall', { timeout: 1_000 });
  }).toPass();
  await expect(talk).toBeFocused();
  await expect(page.locator('[data-panel="skills:hotbar"] [data-slot="1"]')).toHaveAttribute('data-skill', /mend/);
  const full = await mana(page);

  // Held down, 2 answers one page. 2 on the hotbar is a spell on oneself.
  for (let i = 0; i < 4; i++) {
    await page.keyboard.down('Digit2');
    await page.waitForTimeout(100);
  }
  await page.keyboard.up('Digit2');
  await expect(text).toContainText('Press P and invite');
  // No such answer.
  await page.keyboard.press('Digit2');

  // The second press of a double press comes just as the next page does.
  await page.evaluate(() => {
    const key = (type: string) => window.dispatchEvent(new KeyboardEvent(type, { code: 'Digit1', bubbles: true }));
    const observer = new MutationObserver(() => {
      if (document.querySelector('[data-dialogue-text]')?.textContent?.includes('Welcome') !== true) return;
      observer.disconnect();
      key('keydown');
      key('keyup');
      document.body.dataset.second = 'pressed';
    });
    observer.observe(document.querySelector('.tw-panels') ?? document.body, { childList: true, subtree: true });
  });
  await page.keyboard.press('Digit1');
  await expect(page.locator('body')).toHaveAttribute('data-second', 'pressed');
  await page.waitForTimeout(700);
  await expect(text).toContainText('Welcome to the guild hall');
  // The number pad too.
  await page.keyboard.press('Numpad3');
  await expect(text).toContainText('The sandy arena');
  expect(await mana(page)).toBe(full);

  // Out of the conversation the hotbar has its keys again.
  await page.keyboard.press('Escape');
  await expect(talk).toBeHidden();
  await page.keyboard.press('Digit2');
  await expect.poll(() => mana(page)).not.toBe(full);
});

test('an invitation takes the focus from the game, not from a window the player is in', async ({ page, context }) => {
  await play(page, 'guest');
  const host = await context.newPage();
  await play(host, 'host');
  const invite = async () => {
    await host.locator('.tw-chat-input').waitFor();
    await host.keyboard.press('KeyP');
    const field = win(host, 'parties:window').getByPlaceholder('Character name');
    await field.fill('guest');
    await field.press('Enter');
    await host.keyboard.press('KeyP');
  };
  const asked = win(page, 'parties:invites');
  await page.keyboard.press('KeyI');
  await page.keyboard.press('Tab');
  const close = win(page, 'inventory:bag').getByTitle('Close');
  await expect(close).toBeFocused();
  await invite();
  await expect(asked).toBeVisible();
  await expect(close).toBeFocused();
  await asked.getByRole('button', { name: 'Decline' }).click();
  await expect(asked).toBeHidden();
  await page.keyboard.press('KeyI');
  await expect(win(page, 'inventory:bag')).toBeHidden();
  await invite();
  await expect(asked).toBeFocused();
});

test('a clicked button gets no focus ring from the keys of the game, one reached with Tab does', async ({ page }) => {
  await play(page, 'clicker');
  const ring = (button: Locator) => button.evaluate((el) => getComputedStyle(el).outlineStyle !== 'none');
  const tab = page.getByRole('button', { name: 'Local', exact: true });
  const bag = win(page, 'inventory:bag');
  const gameHasFocus = () => page.evaluate(() => document.activeElement === document.body);

  // Walking, a key that nothing uses, and Escape with no window open.
  for (const key of ['KeyS', 'KeyZ', 'Escape']) {
    await tab.click();
    await expect(tab).toBeFocused();
    const before = await app(page).getAttribute('data-self');
    await page.keyboard.press(key);
    if (key === 'KeyS') await expect.poll(() => app(page).getAttribute('data-self')).not.toBe(before);
    expect(await ring(tab), `ring after ${key}`).toBe(false);
    expect(await gameHasFocus(), `focus after ${key}`).toBe(true);
  }

  // A window opened after the click gives the focus back to the game, not to the button.
  await tab.click();
  await page.keyboard.press('KeyI');
  await expect(bag).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(bag).toBeHidden();
  expect(await gameHasFocus()).toBe(true);

  // In a window, the window has the focus then.
  await page.keyboard.press('KeyU');
  const build = win(page, 'building:build');
  await expect(build).toBeFocused();
  const row = build.getByRole('button').nth(1);
  await row.evaluate((el) => {
    const own = document.createElement('button');
    own.textContent = 'Own';
    el.after(own);
  });
  const own = build.getByRole('button', { name: 'Own', exact: true });
  await own.click();
  await expect(own).toBeFocused();
  await page.keyboard.press('KeyD');
  await expect(build).toBeFocused();
  expect(await ring(own)).toBe(false);
  await page.keyboard.press('Escape');
  await expect(build).toBeHidden();

  // Tab goes on from the clicked button, and Shift+Tab comes back to it: that is the keyboard, with a ring.
  await tab.click();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Global', exact: true })).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(tab).toBeFocused();
  expect(await ring(tab)).toBe(true);
  await page.keyboard.press('KeyW');
  await expect(tab).toBeFocused();
  expect(await ring(tab)).toBe(true);
});
