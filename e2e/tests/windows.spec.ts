import { type ChildProcess, spawn } from 'node:child_process';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';

/**
 * Windows and HUD elements keep inside the page and off each other. Runs on
 * a copy of the starter with a server of its own: other browser tests count
 * the players in the town.
 */
const PORT = 5193;
const health = () =>
  fetch(`http://127.0.0.1:${PORT}/health`).then(
    (r) => r.ok,
    () => false,
  );
test.use({ baseURL: `http://127.0.0.1:${PORT}` });

let server: ChildProcess;
test.beforeAll(async () => {
  server = spawn('node', ['e2e/scripts/editor-game.ts', String(PORT), 'windows-game'], {
    cwd: join(import.meta.dirname, '../..'),
    stdio: 'ignore',
  });
  await expect.poll(health, { timeout: 30_000 }).toBe(true);
});
test.afterAll(() => {
  server.kill('SIGTERM');
});

const play = async (page: Page, name: string): Promise<void> => {
  await page.goto(`/?name=${name}`);
  await expect(page.locator('#app')).toHaveAttribute('data-state', 'playing', { timeout: 30_000 });
};
const box = (page: Page, selector: string) =>
  page.locator(selector).evaluate((el) => {
    const { left, right, top, bottom } = el.getBoundingClientRect();
    return { left, right, top, bottom };
  });
const BUILD = '[data-panel="building:build"]';
const HOTBAR = '[data-panel="skills:hotbar"]';

test('a long window ends above the hotbar and scrolls', async ({ page }) => {
  await play(page, 'longwin');
  await page.keyboard.press('KeyU');
  const row = page.locator(`${BUILD} [data-buildable]`).first();
  await expect(row).toBeVisible();
  const short = await box(page, BUILD);
  // More to build than fits on the page.
  await row.evaluate((el) => {
    for (let i = 0; i < 60; i++) el.parentElement?.append(el.cloneNode(true));
  });
  const long = await box(page, BUILD);
  expect(long.bottom).toBeGreaterThan(short.bottom);
  expect(long.bottom).toBeLessThanOrEqual((await box(page, HOTBAR)).top);
  const last = page.locator(`${BUILD} [data-buildable]`).last();
  await expect(last).not.toBeInViewport();
  await page.mouse.move(long.left + 40, long.top + 120);
  await page.mouse.wheel(0, 5000);
  await expect(last).toBeInViewport();
  // The title with its x stays in place.
  await page.locator(BUILD).getByTitle('Close').click();
  await expect(page.locator(BUILD)).toBeHidden();
});

/** Adds copies of a window's last entry until it is longer than any page. */
const lengthen = (page: Page, entry: string): Promise<void> =>
  page
    .locator(entry)
    .last()
    .evaluate((el) => {
      for (let i = 0; i < 60; i++) el.parentElement?.append(el.cloneNode(true));
    });
const BOOK = '[data-panel="skills:book"]';
const BAG = '[data-panel="inventory:bag"]';

for (const [width, height] of [
  [1280, 720],
  [1024, 768],
  [390, 664],
] as const) {
  test(`at ${width}x${height} a long window in the centre ends above the hotbar`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await play(page, `book${width}`);
    await page.keyboard.press('KeyK');
    await expect(page.locator(BOOK)).toBeVisible();
    const middle = async () => {
      const b = await box(page, BOOK);
      return (b.top + b.bottom) / 2;
    };
    // A short one stays in the middle.
    await expect.poll(middle).toBeCloseTo(height / 2, 0);
    await lengthen(page, `${BOOK} .tw-window-body > *`);
    // At 1280 px they are side by side.
    const covers = async (): Promise<boolean> => {
      const [bar, book] = [await box(page, HOTBAR), await box(page, BOOK)];
      return book.right > bar.left && book.bottom > bar.top;
    };
    await expect.poll(covers).toBe(false);
    expect((await box(page, BOOK)).top).toBeGreaterThanOrEqual(0);
    expect(await page.locator(`${BOOK} .tw-window-body`).evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(
      true,
    );
  });

  test(`at ${width}x${height} the window opened last is drawn over the others`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await play(page, `front${width}`);
    /** Whether a click on the middle of a window reaches it. */
    const inSight = (selector: string) =>
      page.locator(selector).evaluate((el) => {
        const b = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint((b.left + b.right) / 2, (b.top + b.bottom) / 2));
      });
    await page.keyboard.press('KeyU');
    await expect(page.locator(`${BUILD} [data-buildable]`).first()).toBeVisible();
    await lengthen(page, `${BUILD} [data-buildable]`);
    await page.keyboard.press('KeyI');
    await expect(page.locator(BAG)).toBeVisible();
    await expect.poll(() => inSight(BAG)).toBe(true);
    // Opened again, the long one is over the bag; closed, the bag is back.
    await page.keyboard.press('KeyU');
    await page.keyboard.press('KeyU');
    await expect.poll(() => inSight(BUILD)).toBe(true);
    await page.keyboard.press('KeyU');
    await expect.poll(() => inSight(BAG)).toBe(true);
  });
}

/** What a module does to style its own panel: it adds a class, or puts its own in place of the engine's. */
const ownClass = (page: Page, selector: string, className: string): Promise<void> =>
  page.locator(selector).evaluate((el, name) => {
    el.setAttribute('class', name);
  }, className);

for (const className of ['tw-hud my-bar', 'my-bar'])
  test(`windows and the chat keep off a HUD panel with the class "${className}"`, async ({ page }) => {
    await play(page, className === 'my-bar' ? 'ownclass' : 'addclass');
    await ownClass(page, HOTBAR, className);
    // A new page size places everything again.
    await page.setViewportSize({ width: 1280, height: 640 });
    await page.keyboard.press('KeyU');
    const row = page.locator(`${BUILD} [data-buildable]`).first();
    await expect(row).toBeVisible();
    await row.evaluate((el) => {
      for (let i = 0; i < 60; i++) el.parentElement?.append(el.cloneNode(true));
    });
    const gap = async (upper: string) => (await box(page, HOTBAR)).top - (await box(page, upper)).bottom;
    await expect.poll(() => gap(BUILD)).toBeGreaterThanOrEqual(0);
    await page.keyboard.press('KeyU');
    await page.setViewportSize({ width: 390, height: 664 });
    await expect.poll(() => gap('[data-panel="chat"]')).toBeGreaterThanOrEqual(0);
  });

test('a window with a class of its own takes the focus and closes with Escape', async ({ page }) => {
  await play(page, 'ownwindow');
  await ownClass(page, BUILD, 'tw-window my-window');
  await page.keyboard.press('KeyU');
  await expect(page.locator(BUILD)).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.locator(BUILD)).toBeHidden();
});

for (const [width, height] of [
  [1280, 720],
  [640, 480],
  [390, 664],
  [320, 568],
] as const)
  test(`at ${width}x${height} the status line covers neither the chat nor the hotbar`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await play(page, `status${width}`);
    const overlaps = async (): Promise<string[]> => {
      const line = await box(page, '.tw-status');
      const over: string[] = [];
      for (const selector of ['.tw-chat-input', HOTBAR]) {
        const b = await box(page, selector);
        if (b.left < line.right && line.left < b.right && b.bottom > line.top) over.push(selector);
      }
      return over;
    };
    await expect.poll(overlaps).toEqual([]);
  });

test('the Invite and Create buttons stay inside their windows on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 664 });
  await play(page, 'narrowbox');
  for (const [key, panel, name] of [
    ['KeyP', 'parties:window', 'Invite'],
    ['KeyG', 'guilds:window', 'Create'],
  ] as const) {
    await page.keyboard.press(key);
    const button = page.locator(`[data-panel="${panel}"]`).getByRole('button', { name });
    await expect(button).toBeVisible();
    const right = await button.evaluate((el) => el.getBoundingClientRect().right);
    expect(right, name).toBeLessThanOrEqual((await box(page, `[data-panel="${panel}"]`)).right);
    await page.keyboard.press(key);
  }
});

test('Enter that sends and Escape both leave the party and guild name boxes', async ({ page }) => {
  await play(page, 'leavebox');
  for (const [key, panel, placeholder] of [
    ['KeyP', 'parties:window', 'Character name'],
    ['KeyG', 'guilds:window', 'Guild name'],
  ] as const) {
    await page.keyboard.press(key);
    const field = page.locator(`[data-panel="${panel}"]`).getByPlaceholder(placeholder);
    await field.click();
    await page.keyboard.type('no!');
    await page.keyboard.press('Enter');
    await expect(field).not.toBeFocused();
    await expect(field).toHaveValue('');
    await page.keyboard.type('d');
    await expect(field).toHaveValue('');
    await field.click();
    await page.keyboard.press('Escape');
    await expect(field).not.toBeFocused();
    // Escape left the box; the window is still open.
    await expect(field).toBeVisible();
    await page.keyboard.press(key);
  }
});

test('the build window names what things cost', async ({ page }) => {
  await play(page, 'buildcost');
  await page.keyboard.press('KeyU');
  await expect(page.locator(`${BUILD} [data-buildable]`, { hasText: 'Chest' })).toContainText('4 Plank');
});
