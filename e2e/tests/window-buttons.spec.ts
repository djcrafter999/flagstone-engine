import { devices, expect, type Page, test } from '@playwright/test';
import { ownGame } from '../scripts/own-game.ts';

/** On a touch screen every window that has a key opens and closes without one. */
const game = ownGame('window-buttons', 5140);
const { isMobile, hasTouch, userAgent } = devices['iPhone 13'];
// One pixel a point: at the phone's three, drawing without a graphics card takes a second for each tap here
// and several on CI. Sizes and places are in points, so nothing else changes.
const PHONE = { viewport: { width: 390, height: 664 }, deviceScaleFactor: 1, isMobile, hasTouch, userAgent };

const WINDOWS: Readonly<Record<string, string>> = {
  'inventory:bag': 'Bag',
  'inventory:equipment': 'Equipment',
  'quests:log': 'Quest log',
  'skills:book': 'Skills',
  'parties:window': 'Party',
  'guilds:window': 'Guild',
  'building:build': 'Build',
  'audio:settings': 'Sound',
};
const row = (page: Page) => page.locator('.tw-window-buttons');
const button = (page: Page, id: string) => row(page).locator(`[data-opens="${id}"]`);
const panel = (page: Page, id: string) =>
  page.locator(`.tw-window[data-panel="${id}"], .tw-window:has(> [data-panel="${id}"])`);

const play = async (page: Page, name: string, windowButtons?: string): Promise<void> => {
  if (windowButtons !== undefined)
    await page.route('**/game/content.json', async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, json: { ...((await response.json()) as object), windowButtons } });
    });
  await page.goto(`${game.url()}/?name=${name}`);
  await expect(page.locator('#app')).toHaveAttribute('data-state', 'playing', { timeout: 30_000 });
};
/** Pairs of elements that cover each other, of the visible ones. */
const overlaps = (page: Page, mine: string, others: readonly string[]): Promise<string[]> =>
  page.evaluate(
    ([a, list]) => {
      const boxes = (selector: string) =>
        [...document.querySelectorAll(selector)].map((el) => el.getBoundingClientRect()).filter((b) => b.height > 0);
      return list.filter((selector) =>
        boxes(selector).some((o) =>
          boxes(a).some((b) => b.left < o.right && o.left < b.right && b.top < o.bottom && o.top < b.bottom),
        ),
      );
    },
    [mine, others] as const,
  );
const HUD = [
  '.tw-chat',
  '[data-panel="skills:hotbar"]',
  '.tw-status',
  '[data-panel="stats:frame"]',
  '.tw-dock-top-right',
];

test.describe('on a phone', () => {
  test.use(PHONE);

  test('each window opens and closes by touch, and the buttons cover nothing', async ({ page }) => {
    await play(page, 'thumbs');
    await expect(row(page).getByRole('button')).toHaveText(Object.values(WINDOWS));
    expect(await overlaps(page, '.tw-window-buttons button', HUD)).toEqual([]);
    for (const id of Object.keys(WINDOWS)) {
      await button(page, id).tap();
      await expect(panel(page, id), id).toBeVisible();
      await expect(button(page, id)).toHaveAttribute('aria-pressed', 'true');
      // Nothing of the HUD lies over the window's content (the chat is where the bag opens).
      const covered = await panel(page, id).evaluate((el) => {
        const b = el.getBoundingClientRect();
        const at = (y: number) => el.contains(document.elementFromPoint(b.x + b.width / 2, y));
        return !(at(b.top + 8) && at(b.bottom - 8));
      });
      expect(covered, id).toBe(false);
      const close = panel(page, id).getByTitle('Close');
      const size = await close.boundingBox();
      expect(size?.width, id).toBeGreaterThanOrEqual(44);
      expect(size?.height, id).toBeGreaterThanOrEqual(44);
      await close.tap();
      await expect(panel(page, id), id).toBeHidden();
      await expect(button(page, id)).toHaveAttribute('aria-pressed', 'false');
      // The button closes it as well.
      await button(page, id).tap();
      await expect(panel(page, id)).toBeVisible();
      await button(page, id).tap();
      await expect(panel(page, id)).toBeHidden();
    }
  });

  test('a game can turn the buttons off', async ({ page }) => {
    await play(page, 'nobuttons', 'never');
    await expect(row(page)).toHaveCount(0);
  });

  test('the login fields have text that Safari does not zoom in on', async ({ page }) => {
    await page.setViewportSize({ width: 300, height: 568 });
    await page.goto(game.url());
    const field = page.locator('.tw-ui-panel input').first();
    await expect(field).toHaveCSS('font-size', '16px');
    const right = await page.locator('.tw-ui-panel').evaluate((el) => el.getBoundingClientRect().right);
    expect(right).toBeLessThanOrEqual(300);
  });
});

test('with a mouse the buttons show only when the game asks for them', async ({ page }) => {
  await play(page, 'mouse');
  await expect(row(page)).toBeHidden();
  await expect(page.locator('[data-panel="stats:frame"]')).toBeVisible();
  const top = () => page.locator('.tw-dock-top-left').evaluate((el) => el.getBoundingClientRect().top);
  expect(await top()).toBe(8);

  await play(page, 'mouse', 'always');
  await expect(row(page)).toBeVisible();
  expect(await overlaps(page, '.tw-window-buttons button', HUD)).toEqual([]);
  await button(page, 'inventory:bag').click();
  await expect(panel(page, 'inventory:bag')).toBeVisible();
  // The key and the button agree.
  await page.keyboard.press('KeyI');
  await expect(panel(page, 'inventory:bag')).toBeHidden();
  await expect(button(page, 'inventory:bag')).toHaveAttribute('aria-pressed', 'false');
});
