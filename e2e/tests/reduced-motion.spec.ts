import { expect, type Page, test } from '@playwright/test';
import { PNG } from 'pngjs';
import { ownGame } from '../scripts/own-game.ts';

/**
 * `prefers-reduced-motion`: beside the starter's campfire, at midnight in the
 * rain, nothing on the map moves by itself. With the setting off all of it does.
 */
const game = ownGame('reduced-motion', 5030, '--without-rats');
const app = (page: Page) => page.locator('#app');

const map = async (page: Page): Promise<PNG> =>
  PNG.sync.read(
    await page.locator('#app > canvas').screenshot({ style: '#app > :not(canvas) { visibility: hidden }' }),
  );

/** The pixels that differ clearly, and the lowest row with one. The time of day changes every colour a little. */
function difference(a: PNG, b: PNG): { pixels: number; bottom: number } {
  let pixels = 0;
  let bottom = -1;
  for (let i = 0; i < a.data.length; i += 4) {
    const far = [0, 1, 2].some((c) => Math.abs((a.data[i + c] ?? 0) - (b.data[i + c] ?? 0)) > 12);
    if (!far) continue;
    pixels++;
    bottom = Math.floor(i / 4 / a.width);
  }
  return { pixels, bottom };
}

test('with less motion the map stands still and floating text stays in its place', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  // 12 tiles a side at zoom 1: no NPC of the town comes into view.
  await page.setViewportSize({ width: 384, height: 384 });
  await page.goto(`${game.url()}/?name=ada`);
  await expect(app(page)).toHaveAttribute('data-state', 'playing', { timeout: 30_000 });
  game.cli('admin', 'teleport', 'ada', '14', '20');
  game.cli('admin', 'lighting:time', '00:00');
  game.cli('admin', 'weather:set', 'starter:rain');
  await expect(app(page)).toHaveAttribute('data-self', '14,20');

  /** How much changes on the map within half a second. */
  const moved = async (): Promise<number> => {
    const before = await map(page);
    await page.waitForTimeout(500);
    return difference(before, await map(page)).pixels;
  };
  // Still once the weather has faded in.
  await expect.poll(moved, { timeout: 30_000 }).toBe(0);

  /** Says something and gives the lowest row of the text over the player, soon after and a second later. */
  const speech = async (): Promise<[number, number]> => {
    const empty = await map(page);
    await page.keyboard.press('Enter');
    // A long line stays for about 9 s, a short one for 2.5 s: too short for two looks on a slow machine.
    await page.keyboard.insertText('hello over there '.repeat(10).trim());
    await page.keyboard.press('Enter');
    await expect.poll(async () => difference(empty, await map(page)).pixels).toBeGreaterThan(20);
    const first = difference(empty, await map(page)).bottom;
    await page.waitForTimeout(1000);
    return [first, difference(empty, await map(page)).bottom];
  };
  const [first, later] = await speech();
  expect(later).toBe(first);
  // Above the name, which is right over the figure in the middle of the view.
  expect(first).toBeLessThan(192 - 16 - 10);

  // The setting counts at once, without loading the page again.
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await expect.poll(moved).toBeGreaterThan(200);
});
