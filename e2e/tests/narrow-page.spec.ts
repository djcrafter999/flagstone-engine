import { expect, type Page, test } from '@playwright/test';

/** For each hotbar slot, whether a click on its centre reaches it. */
const slots = (page: Page): Promise<boolean[]> =>
  page.locator('[data-panel="skills:hotbar"] [data-slot]').evaluateAll((all) =>
    all.map((slot) => {
      const box = slot.getBoundingClientRect();
      return slot.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
    }),
  );
const chatBottom = (page: Page): Promise<number> =>
  page.locator('[data-panel="chat"]').evaluate((el) => window.innerHeight - el.getBoundingClientRect().bottom);

test('in a narrow page the chat sits above the hotbar instead of over it', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 664 });
  await page.goto('/?name=narrow');
  await expect(page.locator('#app')).toHaveAttribute('data-state', 'playing', { timeout: 30_000 });
  await expect.poll(() => slots(page)).toEqual(Array(9).fill(true));
  // A wide page keeps the chat in its corner, also after a resize.
  await page.setViewportSize({ width: 1280, height: 720 });
  await expect.poll(() => chatBottom(page)).toBeLessThan(50);
  expect(await slots(page)).toEqual(Array(9).fill(true));
  await page.setViewportSize({ width: 640, height: 480 });
  await expect.poll(() => slots(page)).toEqual(Array(9).fill(true));
  expect(await chatBottom(page)).toBeGreaterThan(50);
});
