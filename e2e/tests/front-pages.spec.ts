import { expect, type Locator, type Page, test } from '@playwright/test';

/**
 * The pages before play (login, characters, a message) on small phones, with real taps: `fill` and
 * forced clicks also work on a field that lies under something else. The game's HUD is already on the
 * page behind the characters. Short pages stand for a browser's bars, an open keyboard or a phone on its side.
 */
test.use({ isMobile: true, hasTouch: true });

const SIZES = [
  [320, 568],
  [320, 454],
  [360, 664],
  [360, 560],
  [390, 664],
  [568, 320],
] as const;

/** Waits until all of an element is in the page with nothing over it, at its middle and near its corners. */
async function expectFree(el: Locator): Promise<void> {
  await expect
    .poll(() =>
      el.evaluate((node) => {
        const box = node.getBoundingClientRect();
        if (box.left < 0 || box.top < 0 || box.right > window.innerWidth || box.bottom > window.innerHeight)
          return `outside the page: ${JSON.stringify(box)}`;
        for (const [x, y] of [
          [box.x + box.width / 2, box.y + box.height / 2],
          [box.left + 4, box.top + 4],
          [box.right - 4, box.top + 4],
          [box.left + 4, box.bottom - 4],
          [box.right - 4, box.bottom - 4],
        ] as const) {
          const top = document.elementFromPoint(x, y);
          if (top === null || !node.contains(top)) return `under ${top?.className || top?.tagName}`;
        }
        return 'free';
      }),
    )
    .toBe('free');
}

async function type(page: Page, field: Locator, text: string): Promise<void> {
  await expectFree(field);
  await field.tap();
  await page.keyboard.type(text);
  await expect(field).toHaveValue(text);
}

async function tap(button: Locator): Promise<void> {
  await expectFree(button);
  await button.tap();
}

/** Registers a new account with taps, up to the characters page. */
async function register(page: Page, user: string): Promise<void> {
  await page.goto('/');
  const login = page.locator('.tw-ui-login');
  await tap(login.locator('.tw-ui-link'));
  await type(page, login.locator('[name=username]'), user);
  await type(page, login.locator('[name=password]'), 'a-long-password');
  await tap(login.locator('button[type=submit]'));
  await expect(page.locator('.tw-ui-characters')).toBeVisible({ timeout: 20_000 });
  // The chat is there by now: without it this would test nothing.
  await expect(page.locator('[data-panel="chat"]')).toBeVisible();
}

const unique = (prefix: string): string => `${prefix}${Date.now().toString(36)}`.slice(0, 16);

for (const [width, height] of SIZES)
  test.describe(`${width}x${height}`, () => {
    test.use({ viewport: { width, height } });

    test('a new player registers, creates a character, deletes one and plays', async ({ page }) => {
      await register(page, unique(`f${width}${height}`));
      const characters = page.locator('.tw-ui-characters');
      const row = characters.locator('li');
      await expectFree(characters);
      // The longest name there is, which makes the delete button's question the longest.
      const first = unique('WWWWWWW').padEnd(16, 'W');
      const second = unique('Second');
      for (const name of [first, second]) {
        await type(page, characters.locator('[name=character]'), name);
        await tap(characters.locator('form button'));
        await expect(row.filter({ hasText: name })).toBeVisible();
      }
      const wide = row.filter({ hasText: first });
      await tap(wide.locator('.tw-ui-danger'));
      await expect(wide.locator('.tw-ui-danger')).toHaveText(`Really delete ${first}?`);
      await expectFree(wide.getByRole('button', { name: 'Play' }));
      await tap(wide.locator('.tw-ui-danger'));
      await expect(row).toHaveCount(1);
      await tap(row.getByRole('button', { name: 'Play' }));
      await expect(page.locator('#app')).toHaveAttribute('data-state', 'playing', { timeout: 30_000 });
      // In play the pages are gone and the chat takes taps again.
      const chat = page.locator('[data-panel="chat"] input');
      await chat.tap();
      await expect(chat).toBeFocused();
    });
  });

test.describe('320x200', () => {
  test.use({ viewport: { width: 320, height: 200 } });

  test('a page that is taller than the screen scrolls', async ({ page }) => {
    await page.goto('/');
    const login = page.locator('.tw-ui-login');
    await expectFree(login);
    for (const el of [login.locator('h1'), login.locator('button[type=submit]')]) {
      await el.scrollIntoViewIfNeeded();
      await expectFree(el);
    }
  });
});

test.describe('320x454', () => {
  test.use({ viewport: { width: 320, height: 454 } });

  test('the message page fits, and its button works', async ({ page }) => {
    await register(page, unique('m'));
    await page.route('**/game/content.json', (route) => route.abort());
    await page.reload();
    const message = page.getByRole('dialog', { name: 'Message' });
    await expectFree(message);
    await page.unroute('**/game/content.json');
    await tap(message.getByRole('button', { name: 'Try again' }));
    await expectFree(page.locator('.tw-ui-characters'));
  });
});
