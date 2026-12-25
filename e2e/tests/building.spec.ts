import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';

/**
 * M8: the build window. A player on the starter's south-east plot claims
 * it, picks the wooden floor, sees the ghost and clicks a tile; the floor
 * is in the world. Right-click removes it again. Runs on the editor tests'
 * server (its own copy of the starter): the main one lets an address
 * register only ten accounts an hour, and the smoke tests use them.
 */
const root = join(import.meta.dirname, '../..');
test.use({ baseURL: 'http://127.0.0.1:5198' });
const cli = (...args: string[]): unknown =>
  JSON.parse(
    execFileSync('node', ['packages/cli/dist/bin.js', ...args, '--dir', 'e2e/.tmp/editor-game', '--json'], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }),
  );
const groundAt = (x: number, y: number): number => {
  const r = cli('inspect', 'at', String(x), String(y)) as { result: { tiles: { layer: string; tile: number }[] } };
  return r.result.tiles.find((t) => t.layer === 'ground')?.tile ?? -1;
};
const app = (page: Page) => page.locator('#app');

async function pointAt(page: Page, cell: { x: number; y: number }): Promise<{ x: number; y: number }> {
  const box = await page.locator('#app > canvas').boundingBox();
  if (box === null) throw new Error('no canvas');
  let px = box.x + box.width / 2;
  let py = box.y + box.height / 2;
  let size = 32;
  for (let i = 0; i < 6; i++) {
    await page.mouse.move(px, py);
    const [cx = 0, cy = 0] = ((await app(page).getAttribute('data-pointer')) ?? '0,0').split(',').map(Number);
    if (cx === cell.x && cy === cell.y) return { x: px, y: py };
    if (i === 0) {
      // Measure the tile size on screen: one tile to the right.
      await page.mouse.move(px + 16, py);
      const [nx = cx] = ((await app(page).getAttribute('data-pointer')) ?? '0,0').split(',').map(Number);
      if (nx === cx) size = 48;
    }
    px += (cell.x - cx) * size;
    py += (cell.y - cy) * size;
  }
  throw new Error(`could not point at ${cell.x},${cell.y}`);
}

test('the build window claims a plot, shows a ghost and builds where the player clicks (M8)', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/?name=builder');
  await expect(app(page)).toHaveAttribute('data-state', 'playing', { timeout: 30_000 });
  expect(cli('admin', 'teleport', 'builder', '28', '29')).toMatchObject({ ok: true });
  expect(cli('admin', 'inventory:give', 'builder', 'starter:plank', '3')).toMatchObject({ ok: true });
  await expect(app(page)).toHaveAttribute('data-self', '28,29');

  await page.keyboard.press('KeyU');
  const panel = page.locator('[data-panel="building"]');
  await expect(panel.locator('[data-plot]')).toContainText('South-east plot: unclaimed');
  await panel.locator('[data-action="claim"]').click();
  await expect(panel.locator('[data-plot]')).toContainText('South-east plot: yours');
  await panel.locator('[data-buildable="starter:wood_floor"]').click();

  const target = { x: 30, y: 30 };
  const at = await pointAt(page, target);
  expect(groundAt(target.x, target.y)).not.toBe(4);
  await page.mouse.click(at.x, at.y);
  await expect.poll(() => groundAt(target.x, target.y)).toBe(4);
  await page.mouse.click(at.x, at.y, { button: 'right' });
  await expect.poll(() => groundAt(target.x, target.y)).not.toBe(4);
  // The player did not walk off to the clicked tile.
  await expect(app(page)).toHaveAttribute('data-self', '28,29');
  expect(errors).toEqual([]);
});

test('the build window claims a plot for the player guild (#91)', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  // The plot may still be the first test's: free it.
  try {
    cli('admin', 'building:unclaim', 'starter:town', 'plot_se');
  } catch {
    // Nobody owned it.
  }
  await page.goto('/?name=guildlead');
  await expect(app(page)).toHaveAttribute('data-state', 'playing', { timeout: 30_000 });
  await page.keyboard.press('KeyG');
  const guild = page.locator('[data-panel="guilds:window"]');
  await guild.getByPlaceholder('Guild name').fill('Plot Owls');
  await guild.getByRole('button', { name: 'Create' }).click();
  await expect(guild.locator('[data-guild-name]')).toContainText('Plot Owls');
  await page.keyboard.press('KeyG');

  expect(cli('admin', 'teleport', 'guildlead', '28', '29')).toMatchObject({ ok: true });
  await expect(app(page)).toHaveAttribute('data-self', '28,29');
  await page.keyboard.press('KeyU');
  const panel = page.locator('[data-panel="building"]');
  await expect(panel.locator('[data-plot]')).toContainText('South-east plot: unclaimed');
  await panel.locator('[data-action="claim-guild"]').click();
  await expect(panel.locator('[data-plot]')).toContainText('South-east plot: guild Plot Owls');
  await expect(panel.locator('[data-action="abandon"]')).toBeVisible();
  expect(errors).toEqual([]);
});

test('a built chest opens beside the bag; stacks are dragged in and out (#147)', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  // The plot may still be another test's: free it.
  try {
    cli('admin', 'building:unclaim', 'starter:town', 'plot_se');
  } catch {
    // Nobody owned it.
  }
  await page.goto('/?name=keeper');
  await expect(app(page)).toHaveAttribute('data-state', 'playing', { timeout: 30_000 });
  expect(cli('admin', 'teleport', 'keeper', '28', '29')).toMatchObject({ ok: true });
  expect(cli('admin', 'inventory:give', 'keeper', 'starter:plank', '9')).toMatchObject({ ok: true });
  await expect(app(page)).toHaveAttribute('data-self', '28,29');
  await page.keyboard.press('KeyU');
  const build = page.locator('[data-panel="building"]');
  await build.locator('[data-action="claim"]').click();
  await expect(build.locator('[data-plot]')).toContainText('South-east plot: yours');
  await build.locator('[data-buildable="starter:chest"]').click();
  const target = { x: 30, y: 30 };
  const at = await pointAt(page, target);
  await page.mouse.click(at.x, at.y);
  const things = (): string => JSON.stringify(cli('inspect', 'at', '30', '30'));
  await expect.poll(things).toContain('Chest');
  // Close the build window, then click the chest: the player walks next to it and it opens, with the bag.
  await page.keyboard.press('KeyU');
  await page.mouse.click(at.x, at.y);
  const chest = page.locator('[data-panel="inventory:container"]');
  const bag = page.locator('[data-panel="inventory:bag"]');
  await expect(chest).toBeVisible();
  await expect(chest.locator('[data-container-name]')).toHaveText('Chest');
  await expect(chest.locator('[data-slot]')).toHaveCount(10);
  await expect(bag).toBeVisible();

  const planks = '[data-item="starter:plank"]';
  await bag.locator(planks).dragTo(chest.locator('[data-slot="container:3"]'));
  await expect(chest.locator(`[data-slot="container:3"]${planks}`)).toHaveText('5');
  await expect(bag.locator(planks)).toHaveCount(0);

  // Taking it down is refused while it holds something.
  await page.keyboard.press('KeyU');
  await build.locator('[data-buildable="starter:chest"]').click();
  const now = await pointAt(page, target);
  await page.mouse.click(now.x, now.y, { button: 'right' });
  await expect(chest.locator(planks)).toHaveCount(1);
  expect(things()).toContain('Chest');
  await chest.locator(planks).dragTo(bag.locator('[data-slot="bag:2"]'));
  await expect(bag.locator(`[data-slot="bag:2"]${planks}`)).toHaveText('5');
  await page.mouse.click(now.x, now.y, { button: 'right' });
  await expect.poll(things).not.toContain('Chest');
  await expect(chest).toBeHidden();
  expect(errors).toEqual([]);
});
