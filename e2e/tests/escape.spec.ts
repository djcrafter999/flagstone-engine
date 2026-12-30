import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';

/**
 * Escape closes the window that opened last, one per press, and clears
 * the combat target only when no window is open. While the player types it
 * closes nothing. A window closed this way is closed on the server too.
 */
const app = (page: Page) => page.locator('#app');
const cli = (...args: string[]): { ok: boolean; output?: string; result?: unknown } =>
  JSON.parse(
    execFileSync('node', ['packages/cli/dist/bin.js', ...args, '--dir', 'examples/starter', '--json'], {
      cwd: join(import.meta.dirname, '../..'),
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }),
  );
const components = (id: string) =>
  (cli('inspect', 'entity', id).result as { components: Record<string, unknown> }).components;
const tile = (value: string | null) => (value ?? '').split(',').map((v) => Math.round(Number(v)));

/** Clicks where an entity stands now; it may walk away first, so callers retry. */
async function clickEntity(page: Page, id: string): Promise<void> {
  const at = components(id)['core:position'] as { x: number; y: number };
  const [x = 0, y = 0] = tile(await app(page).getAttribute('data-self-drawn'));
  const box = await page.locator('#app > canvas').boundingBox();
  if (box === null) throw new Error('no canvas');
  // The starter's 32 px tiles draw at zoom 1, with the player in the middle.
  await page.mouse.click(box.x + box.width / 2 + (at.x - x) * 32, box.y + box.height / 2 + (at.y - y) * 32);
}

/** Each attempt (a retry, --repeat-each) has its own spot: lurkers of an earlier one stay and would join in. */
const SPOTS: readonly [number, number][] = [
  [27, 20],
  [18, 22],
  [5, 10],
];

test('Escape closes the newest window first, then clears the target', async ({ page }, testInfo) => {
  const [x, y] = SPOTS[(testInfo.retry + testInfo.repeatEachIndex) % SPOTS.length] ?? [27, 20];
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/?name=escaper');
  await expect(app(page)).toHaveAttribute('data-state', 'playing', { timeout: 30_000 });
  expect(cli('admin', 'teleport', 'escaper', String(x), String(y)).ok).toBe(true);
  // A taken tile moves the player one aside.
  await expect
    .poll(async () => {
      const [px = 0, py = 0] = tile(await app(page).getAttribute('data-self-drawn'));
      return Math.max(Math.abs(px - x), Math.abs(py - y));
    })
    .toBeLessThanOrEqual(1);

  const spawned = cli('admin', 'npc:spawn', 'starter:lurker', String(x + 1), String(y));
  const lurker = /entity (\d+)/.exec(spawned.output ?? '')?.[1] ?? '';
  const target = page.locator('[data-panel="combat:target"]');
  await expect(async () => {
    await clickEntity(page, lurker);
    await expect(target).toHaveAttribute('data-target', lurker, { timeout: 1_000 });
  }).toPass({ timeout: 15_000 });

  const bag = page.locator('[data-panel="inventory:bag"]');
  const quests = page.locator('[data-panel="quests:log"]');
  await page.keyboard.press('KeyL');
  await page.keyboard.press('KeyI');
  await expect(quests).toBeVisible();
  await expect(bag).toBeVisible();

  // Typing: Escape leaves the chat input and closes nothing.
  await page.keyboard.press('Enter');
  const chat = page.locator('.tw-chat-input');
  await expect(chat).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(chat).not.toBeFocused();
  await expect(bag).toBeVisible();

  // The bag opened last, so it goes first; the target stays until no window is open.
  await page.keyboard.press('Escape');
  await expect(bag).toBeHidden();
  await expect(quests).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(quests).toBeHidden();
  await expect(target).toHaveAttribute('data-target', lurker);
  await page.keyboard.press('Escape');
  await expect(target).not.toHaveAttribute('data-target', lurker);

  // A window the server opened: Escape closes the shop there too.
  expect(cli('admin', 'shops:open', 'escaper', 'starter:general').ok).toBe(true);
  const shop = page.locator('[data-panel="shops:window"]');
  await expect(shop).toBeVisible();
  const self = (cli('inspect', 'players').result as { name: string; entity: number }[]).find(
    (p) => p.name === 'escaper',
  );
  if (self === undefined) throw new Error('escaper is not listed');
  expect(components(String(self.entity))['shops:open']).not.toBeNull();
  await page.keyboard.press('Escape');
  await expect(shop).toBeHidden();
  await expect.poll(() => components(String(self.entity))['shops:open']).toBeNull();
  expect(errors).toEqual([]);
});
