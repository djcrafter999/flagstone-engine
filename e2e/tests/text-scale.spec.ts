import { devices, expect, type Page, test } from '@playwright/test';
import { ownGame } from '../scripts/own-game.ts';

/** Text in windows and the HUD grows with `uiTextScale`, and none of it is cut off. */
const game = ownGame('text-scale', 5120);
const WINDOWS = ['KeyI', 'KeyC', 'KeyK', 'KeyL', 'KeyP', 'KeyG', 'KeyU', 'KeyO'];

const play = async (page: Page, name: string, scale: number): Promise<void> => {
  await page.route('**/game/content.json', async (route) => {
    const response = await route.fetch();
    const content = (await response.json()) as object;
    await route.fulfill({ response, json: { ...content, uiTextScale: scale, windowButtons: 'always' } });
  });
  await page.goto(`${game.url()}/?name=${name}`);
  await expect(page.locator('#app')).toHaveAttribute('data-state', 'playing', { timeout: 30_000 });
};

/** Texts that stick out of the page, their panel or their slot, or out of a box that hides what does not fit. */
const cutOff = (page: Page): Promise<string[]> =>
  page.evaluate(() => {
    const out: string[] = [];
    const walker = document.createTreeWalker(
      document.querySelector('.tw-panels') ?? document.body,
      NodeFilter.SHOW_TEXT,
    );
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const parent = node.parentElement;
      if (parent === null || parent.tagName === 'STYLE' || (node.textContent ?? '').trim() === '') continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const text = range.getBoundingClientRect();
      if (text.width === 0) continue;
      const sticksOut = (box: DOMRect, down: boolean) =>
        text.left < box.left - 1 ||
        text.right > box.right + 1 ||
        (down && (text.top < box.top - 1 || text.bottom > box.bottom + 1));
      // The chat is wider than its dock on a phone, and nothing hides that part of it.
      const panel = parent.closest('.tw-window, .tw-hud:not([data-panel="chat"]), .tw-window-buttons');
      const tight = parent.closest('button, [data-slot], [data-stat]');
      if (
        sticksOut(new DOMRect(0, 0, window.innerWidth, window.innerHeight), false) ||
        (panel !== null && sticksOut(panel.getBoundingClientRect(), false)) ||
        (tight !== null && sticksOut(tight.getBoundingClientRect(), true))
      )
        out.push(node.textContent ?? '');
    }
    return out;
  });

/** Contrast of an element's text on the nearest background around it, laid over the grass of the starter. */
const contrastOnGrass = (page: Page, selector: string): Promise<number> =>
  page.locator(selector).evaluate((el) => {
    const parse = (color: string): number[] => (color.match(/[\d.]+/g) ?? []).map(Number);
    const light = (rgb: readonly number[]): number => {
      const [r = 0, g = 0, b = 0] = rgb.map((v) =>
        v / 255 <= 0.03928 ? v / 3294.6 : ((v / 255 + 0.055) / 1.055) ** 2.4,
      );
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const panel = el.closest('.tw-hud') ?? el;
    const [r = 0, g = 0, b = 0, alpha = 1] = parse(getComputedStyle(panel).backgroundColor);
    const grass = [61, 122, 55];
    const back = [r, g, b].map((v, i) => v * alpha + (grass[i] ?? 0) * (1 - alpha));
    const [low = 0, high = 0] = [light(parse(getComputedStyle(el).color)), light(back)].sort((x, y) => x - y);
    return (high + 0.05) / (low + 0.05);
  });

for (const [width, height] of [
  [1280, 720],
  [390, 664],
] as const)
  for (const scale of [1, 1.5])
    test(`at ${width}x${height} and ${scale} times the size no text is cut off`, async ({ page, context }) => {
      await page.setViewportSize({ width, height });
      await play(page, 'reader', scale);
      const other = await context.newPage();
      await play(other, 'companion', 1);
      await other.keyboard.press('KeyP');
      await other.locator('[data-panel="parties:window"] input').fill('reader');
      await other.keyboard.press('Enter');
      const asked = page.locator('[data-panel="parties:invites"]');
      await expect(asked).toBeVisible();
      expect(await cutOff(page), 'invitation').toEqual([]);
      await asked.getByRole('button', { name: 'Join' }).click();
      const member = '[data-panel="parties:frames"] [data-member="companion"] > div:first-child';
      await expect(page.locator(member)).toHaveCSS('font-size', `${11 * scale}px`);
      expect(await contrastOnGrass(page, member)).toBeGreaterThanOrEqual(4.5);
      expect(await contrastOnGrass(page, '[data-pvp-mode]')).toBeGreaterThanOrEqual(4.5);

      game.cli('admin', 'inventory:give', 'reader', 'starter:potion', '5');
      for (const key of WINDOWS) {
        await page.keyboard.press(key);
        await expect(page.locator('.tw-window:visible')).toHaveCount(1);
        expect(await cutOff(page), key).toEqual([]);
        await page.keyboard.press(key);
      }
      game.cli('admin', 'shops:open', 'reader', 'starter:general');
      const shop = page.locator('[data-panel="shops:window"]');
      await expect(shop.getByRole('button', { name: 'Sell all' })).toBeVisible();
      await expect(shop.getByRole('button', { name: 'Sell all' })).toHaveCSS('font-size', /^1[39]\.33|^20px/);
      expect(await cutOff(page), 'shop').toEqual([]);
    });

/** The font sizes of the fields that are on the page, by window. Moving a slider makes no browser zoom. */
const fieldSizes = async (page: Page): Promise<Record<string, number>> => {
  const sizes: Record<string, number> = {};
  for (const key of ['KeyP', 'KeyG']) {
    await page.keyboard.press(key);
    await expect(page.locator('.tw-window:visible input')).toBeVisible();
    Object.assign(
      sizes,
      await page
        .locator('.tw-panels input:visible')
        .evaluateAll((all) =>
          Object.fromEntries(
            all.map((el) => [
              el.closest<HTMLElement>('[data-panel]')?.dataset.panel ?? '',
              Number.parseFloat(getComputedStyle(el).fontSize),
            ]),
          ),
        ),
    );
    await page.keyboard.press(key);
  }
  return sizes;
};

test.describe('on a touch screen', () => {
  const { isMobile, hasTouch, userAgent } = devices['iPhone 13'];
  test.use({ viewport: { width: 390, height: 664 }, deviceScaleFactor: 1, isMobile, hasTouch, userAgent });

  for (const [scale, chat, field] of [
    [1, 16, 16],
    [1.5, 18, 20],
  ] as const)
    test(`at ${scale} times the size no field has text under 16 px, so Safari does not zoom in`, async ({ page }) => {
      await play(page, 'toucher', scale);
      const sizes = await fieldSizes(page);
      expect(Object.keys(sizes).sort()).toEqual(['chat', 'guilds:window', 'parties:window']);
      expect(sizes.chat).toBeCloseTo(chat, 1);
      expect(sizes['guilds:window']).toBeCloseTo(field, 1);
      expect(sizes['parties:window']).toBeCloseTo(field, 1);
      expect(await cutOff(page)).toEqual([]);
    });
});

test('with a mouse the fields keep their size', async ({ page }) => {
  await play(page, 'mouser', 1);
  const sizes = await fieldSizes(page);
  expect(sizes.chat).toBe(12);
  expect(sizes['parties:window']).toBeCloseTo(13.33, 1);
});
