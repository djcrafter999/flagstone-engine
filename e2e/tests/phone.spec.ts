import { devices, expect, test } from '@playwright/test';

const { viewport, deviceScaleFactor, isMobile, hasTouch, userAgent } = devices['iPhone 13'];
test.use({ viewport, deviceScaleFactor, isMobile, hasTouch, userAgent });

test('a phone lays the page out at its own width, and a tap walks', async ({ page }) => {
  await page.goto('/?name=phone');
  const app = page.locator('#app');
  await expect(app).toHaveAttribute('data-state', 'playing', { timeout: 30_000 });
  expect(await page.evaluate(() => window.innerWidth)).toBe(390);
  const before = await app.getAttribute('data-self');
  // Two tiles above the player in the middle of the screen, clear of the chat. Not to the right: the mayor
  // wanders there, and a tap on them starts a talk instead.
  await page.touchscreen.tap(195, 332 - 64);
  await expect.poll(() => app.getAttribute('data-self')).not.toBe(before);
});
