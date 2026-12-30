import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';

/**
 * A skill's `requires` script refuses it, and the player sees the
 * skill's own line for the code, at the start and at the end of a cast.
 * A status with `showTime: false` has no seconds on its icon.
 * Runs on its own copy of the starter, because it adds skills and a script
 * and the editor tests' server tells every editor about changed files.
 */
const root = join(import.meta.dirname, '../..');
const PORT = 5197;
const folder = 'skills-game';
const game = join(root, 'e2e/.tmp', folder);
const app = (page: Page) => page.locator('#app');
const admin = (...args: string[]): { ok?: boolean } => {
  try {
    return JSON.parse(
      execFileSync('node', ['packages/cli/dist/bin.js', 'admin', ...args, '--dir', game, '--json'], {
        cwd: root,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }),
    ) as { ok?: boolean };
  } catch {
    return { ok: false };
  }
};

const skill = (name: string, castMs: number, line: string) =>
  JSON.stringify({
    name,
    targeting: 'self',
    affects: 'allies',
    cost: { mana: 10 },
    castMs,
    requires: 'starter:only_while_starting',
    refusals: { not_here: line },
    effects: [{ heal: 1 }],
  });
// Allows Chant when it starts and refuses it when its cast ends; refuses Ritual at once.
const SCRIPT = `import type { EntityId } from '@flagstone-engine/schema';
import { defineScript } from '@flagstone-engine/sim';
import { Casting } from '@flagstone-engine/skills/shared';

export const onlyWhileStarting = defineScript<{ caster: EntityId; skill: string }>(
  'starter:only_while_starting',
  (ctx, { caster, skill }) =>
    skill === 'starter:chant' && (ctx.instance.entities.get(caster, Casting) ?? null) === null ? undefined : 'not_here',
);
`;

let server: ChildProcess;
test.beforeAll(async () => {
  server = spawn('node', ['e2e/scripts/editor-game.ts', String(PORT), folder], { cwd: root, stdio: 'ignore' });
  await expect
    .poll(
      () =>
        fetch(`http://127.0.0.1:${PORT}/health`).then(
          (r) => r.ok,
          () => false,
        ),
      { timeout: 30_000 },
    )
    .toBe(true);
  writeFileSync(join(game, 'scripts/only_while_starting.ts'), SCRIPT);
  writeFileSync(join(game, 'content/skills/ritual.json'), skill('Ritual', 0, 'Only near water'));
  writeFileSync(join(game, 'content/skills/chant.json'), skill('Chant', 500, 'The water is gone'));
  const day = { durationMs: 86_400_000 };
  mkdirSync(join(game, 'content/statuses'), { recursive: true });
  writeFileSync(join(game, 'content/statuses/blessed.json'), JSON.stringify({ name: 'Blessed', ...day }));
  writeFileSync(
    join(game, 'content/statuses/laden.json'),
    JSON.stringify({ name: 'Laden', ...day, showTime: false, stacking: 'stack', maxStacks: 3 }),
  );
});
test.afterAll(() => {
  server.kill('SIGTERM');
});

test('a refused skill shows its own line, at once and when a cast ends', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  // Floating text is drawn on a canvas, so note every text the page draws.
  await page.addInitScript(() => {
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
  // A line lasts 1.2 s, less than one frame can take on a busy machine, so press until it was drawn: a refusal is free.
  const pressUntilDrawn = (key: string, text: string) =>
    expect(async () => {
      await page.keyboard.press(key);
      await expect
        .poll(() => page.evaluate((t) => (window as unknown as { drawn: Set<string> }).drawn.has(t), text), {
          timeout: 3_000,
          message: `the page draws "${text}"`,
        })
        .toBe(true);
    }).toPass({ timeout: 20_000 });

  const url = `http://127.0.0.1:${PORT}/?name=caster`;
  await page.goto(url);
  await expect(app(page)).toHaveAttribute('data-state', 'playing', { timeout: 30_000 });
  // The dev server has read the new files once it can teach the skills.
  for (const id of ['starter:ritual', 'starter:chant'])
    await expect.poll(() => admin('skills:learn', 'caster', id).ok, { timeout: 20_000 }).toBe(true);
  await page.goto(url);
  await expect(app(page)).toHaveAttribute('data-state', 'playing', { timeout: 30_000 });
  const hotbar = page.locator('[data-panel="skills:hotbar"]');
  await expect(hotbar.locator('[data-slot="2"]')).toHaveAttribute('data-skill', 'starter:ritual');
  await expect(hotbar.locator('[data-slot="3"]')).toHaveAttribute('data-skill', 'starter:chant');

  await pressUntilDrawn('Digit3', 'Only near water');
  await pressUntilDrawn('Digit4', 'The water is gone');
  expect(errors).toEqual([]);
});

test('a status with showTime: false shows no seconds', async ({ page }) => {
  const url = `http://127.0.0.1:${PORT}/?name=porter`;
  await page.goto(url);
  await expect(app(page)).toHaveAttribute('data-state', 'playing', { timeout: 30_000 });
  // The dev server has read the new files once it can apply the statuses.
  for (const id of ['starter:blessed', 'starter:laden', 'starter:laden'])
    await expect.poll(() => admin('skills:status', 'porter', id).ok, { timeout: 20_000 }).toBe(true);
  await page.goto(url);
  await expect(app(page)).toHaveAttribute('data-state', 'playing', { timeout: 30_000 });
  const chip = (id: string) => page.locator(`[data-panel="skills:statuses"] [data-status="${id}"]`);
  await expect(chip('starter:blessed')).toHaveText(/^Blessed \d+s$/);
  await expect(chip('starter:laden')).toHaveText('Laden x2');
});
