import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { ownGame } from '../scripts/own-game.ts';

/**
 * A quest's `tracker` field: `false` keeps it out of the tracker, a list of
 * maps shows it there only. The quest log has all of them. Runs on its own copy of the
 * starter, because it adds quests.
 */
const game = ownGame('quest-tracker', 5130);

test('a quest can stay out of the tracker, or show on some maps only', async ({ page }) => {
  const quest = (id: string, name: string, more: object) =>
    writeFileSync(
      join(import.meta.dirname, `../.tmp/quest-tracker-game-${test.info().parallelIndex}/content/quests/${id}.json`),
      JSON.stringify({ name, stages: [{ objectives: [{ custom: id, text: `Do ${id}` }] }], ...more }),
    );
  quest('plain', 'Plain errand', {});
  quest('quiet', 'Quiet errand', { tracker: false });
  quest('deep', 'Deep errand', { tracker: ['starter:cave'] });

  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const url = `${game.url()}/?name=runner`;
  const playing = () => expect(page.locator('#app')).toHaveAttribute('data-state', 'playing', { timeout: 30_000 });
  await page.goto(url);
  await playing();
  const admin = (...args: string[]): boolean => {
    try {
      return (game.cli('admin', ...args) as { ok: boolean }).ok;
    } catch {
      return false;
    }
  };
  // The dev server has read the new files once it can start the quests.
  for (const id of ['plain', 'quiet', 'deep'])
    await expect.poll(() => admin('quests:start', 'runner', `starter:${id}`), { timeout: 20_000 }).toBe(true);
  await page.goto(url);
  await playing();

  const tracked = page.locator('[data-panel="quests:tracker"] [data-quest]');
  await expect(tracked).toHaveText(['Plain errand']);
  const log = page.locator('[data-panel="quests:log"]');
  await page.keyboard.press('KeyL');
  for (const name of ['Plain errand', 'Quiet errand', 'Deep errand']) await expect(log).toContainText(name);
  await page.keyboard.press('KeyL');

  expect(admin('teleport', 'runner', '3', '3', '0', 'starter:cave')).toBe(true);
  await expect(tracked).toHaveText(['Plain errand', 'Deep errand']);
  expect(admin('teleport', 'runner', '12', '9', '0', 'starter:town')).toBe(true);
  await expect(tracked).toHaveText(['Plain errand']);

  // Nothing left to track: the tracker goes away, the log keeps the others.
  expect(admin('quests:reset', 'runner', 'starter:plain')).toBe(true);
  await expect(page.locator('[data-panel="quests:tracker"]')).toBeHidden();
  expect(errors).toEqual([]);
});
