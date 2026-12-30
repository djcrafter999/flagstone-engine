import { expect, type Page, test } from '@playwright/test';
import { ownGame } from '../scripts/own-game.ts';

/**
 * With the stats module's `showLevel: false` no level and no XP shows: not in
 * the character frame, the target frame or the party window, and a level-up
 * floats no text.
 */
const game = ownGame('hidden-level', 5140, '--hide-levels', '--without-rats');
const app = (page: Page) => page.locator('#app');

test('showLevel: false leaves levels and XP out of the page', async ({ browser }) => {
  const context = await browser.newContext();
  // Floating text is drawn on a canvas, so note every text the page draws.
  await context.addInitScript(() => {
    const drawn = new Set<string>();
    (window as unknown as { drawn: Set<string> }).drawn = drawn;
    for (const proto of [CanvasRenderingContext2D.prototype, OffscreenCanvasRenderingContext2D.prototype]) {
      const fill = proto.fillText;
      proto.fillText = function (this: typeof proto, text: string, ...rest: [number, number, number?]) {
        drawn.add(text);
        fill.call(this, text, ...rest);
      };
    }
  });
  const [a, b] = [await context.newPage(), await context.newPage()];
  const errors: string[] = [];
  for (const [page, name] of [
    [a, 'ann'],
    [b, 'ben'],
  ] as const) {
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(`${game.url()}/?name=${name}`);
    await expect(app(page)).toHaveAttribute('data-state', 'playing', { timeout: 30_000 });
  }

  const frame = a.locator('[data-panel="stats:frame"]');
  const health = frame.locator('[data-stat="health"]');
  await expect(health).toBeVisible();
  await expect(frame.locator('[data-stat="level"], [data-stat="xp"]')).toHaveCount(0);

  // A level-up counts (health grows) and shows nothing.
  const before = await health.getAttribute('data-value');
  expect(game.cli('admin', 'stats:xp', 'ann', '100')).toMatchObject({ ok: true });
  await expect(health).not.toHaveAttribute('data-value', before ?? '');
  // Something that does float afterwards, so the level's text would have been drawn by then.
  // It lasts 1.2 s, less than one frame can take on a busy machine, so press until it was drawn: a refusal is free.
  const drawn = () => a.evaluate(() => [...(window as unknown as { drawn: Set<string> }).drawn]);
  await a.bringToFront();
  await expect(async () => {
    await a.keyboard.press('Digit1');
    await expect.poll(drawn, { timeout: 3_000 }).toContain('No target');
  }).toPass({ timeout: 20_000 });
  expect((await drawn()).filter((t) => t.startsWith('Level'))).toEqual([]);

  // The party window names members only.
  await a.keyboard.press('KeyP');
  const party = a.locator('[data-panel="parties:window"]');
  await party.getByPlaceholder('Character name').fill('ben');
  await party.getByRole('button', { name: 'Invite' }).click();
  await b.locator('[data-party-invite]').getByRole('button', { name: 'Join' }).click();
  await expect(party).toContainText('★ ann');
  await expect(party).not.toContainText('Lv');
  // The member frame still has its health bar.
  const member = a.locator('[data-member="ben"]');
  await expect(member).toHaveText('ben');
  await expect(member.locator('> *')).toHaveCount(2);
  await a.keyboard.press('KeyP');

  // The target frame has the name alone: click a lurker beside the player.
  await a.bringToFront();
  const spawned = game.cli('admin', 'teleport', 'ann', '28', '10');
  expect(spawned).toMatchObject({ ok: true });
  await expect(app(a)).toHaveAttribute('data-self-drawn', /^28(\.0+)?,10(\.0+)?$/);
  expect(game.cli('admin', 'npc:spawn', 'starter:lurker', '29', '10')).toMatchObject({ ok: true });
  const box = await a.locator('#app > canvas').boundingBox();
  if (box === null) throw new Error('no canvas');
  const [cx, cy] = [box.x + box.width / 2, box.y + box.height / 2];
  const pointer = async () => ((await app(a).getAttribute('data-pointer')) ?? '').split(',').map(Number);
  const target = a.locator('[data-panel="combat:target"]');
  await expect(async () => {
    await a.mouse.move(cx, cy);
    const [px = 0, py = 0] = await pointer();
    // The starter's 32 px tiles draw at zoom 1.
    await a.mouse.click(cx + (29 - px) * 32, cy + (10 - py) * 32);
    await expect(target).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 10_000 });
  await expect(target).toContainText('Cave Lurker');
  await expect(target).not.toContainText('level');
  expect(errors).toEqual([]);
  await context.close();
});
