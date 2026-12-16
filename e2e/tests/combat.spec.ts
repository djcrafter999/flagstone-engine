import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';

const app = (page: Page) => page.locator('#app');

/** Runs a CLI command (`admin`, `inspect`) against the starter's dev server. */
function cli(...args: string[]): { ok: boolean; output?: string; result?: unknown } {
  const out = execFileSync('node', ['packages/cli/dist/bin.js', ...args, '--dir', 'examples/starter', '--json'], {
    cwd: join(import.meta.dirname, '../..'),
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  return JSON.parse(out) as { ok: boolean; output?: string; result?: unknown };
}

/** Spawns a Cave Lurker (sturdier than a rat) near a tile; returns its entity ID and tile. */
function spawnLurker(x: number, y: number): { id: string; x: number; y: number } {
  const spawned = cli('admin', 'npc:spawn', 'starter:lurker', String(x), String(y));
  const id = /entity (\d+)/.exec(spawned.output ?? '')?.[1];
  if (!spawned.ok || id === undefined) throw new Error(`npc:spawn failed: ${JSON.stringify(spawned)}`);
  const entity = cli('inspect', 'entity', id).result as { components: Record<string, { x: number; y: number }> };
  const pos = entity.components['core:position'];
  if (pos === undefined) throw new Error(`lurker ${id} has no position`);
  return { id, x: pos.x, y: pos.y };
}

const tileOf = (value: string | null) => (value ?? '').split(',').map((v) => Math.round(Number(v)));
const at = async (page: Page) => tileOf(await app(page).getAttribute('data-self'));

/** Teleports the player and waits until the page draws them there; returns the tile (a taken tile moves them aside). */
async function teleport(page: Page, x: number, y: number): Promise<number[]> {
  expect(cli('admin', 'teleport', 'fighter', String(x), String(y))).toMatchObject({ ok: true });
  await expect
    .poll(async () => (([px = 0, py = 0]) => Math.max(Math.abs(px - x), Math.abs(py - y)))(await at(page)), {
      timeout: 5_000,
    })
    .toBeLessThanOrEqual(1);
  await settle(page);
  return at(page);
}

/** Waits until the drawn player stands on the server's tile (the camera follows the drawn player). */
async function settle(page: Page): Promise<void> {
  await expect
    .poll(async () => `${tileOf(await app(page).getAttribute('data-self-drawn'))}` === `${await at(page)}`, {
      timeout: 10_000,
    })
    .toBe(true);
}

/** Clicks a map tile: finds it from the tile under the canvas centre, and checks the page agrees before clicking. */
async function clickTile(page: Page, x: number, y: number): Promise<void> {
  await settle(page);
  const box = await page.locator('#app > canvas').boundingBox();
  if (box === null) throw new Error('no canvas');
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  await page.mouse.move(cx, cy);
  await expect(app(page)).toHaveAttribute('data-pointer', /^\d+,\d+$/);
  const [px = 0, py = 0] = tileOf(await app(page).getAttribute('data-pointer'));
  // The starter's 32 px tiles draw at zoom 1.
  await page.mouse.move(cx + (x - px) * 32, cy + (y - py) * 32);
  await expect(app(page)).toHaveAttribute('data-pointer', `${x},${y}`);
  await page.mouse.down();
  await page.mouse.up();
}

// flagstone-engine#1: the combat client walked the player back to its target
// every 400 ms, so walking away only worked after Escape.
// Each attempt (a CI retry, --repeat-each) uses its own spots: the lurkers of an earlier attempt stay
// near where they were spawned (no despawn command), and would join in.
const SPOTS: readonly { click: [number, number]; key: [number, number] }[] = [
  { click: [25, 29], key: [8, 30] },
  { click: [30, 19], key: [12, 21] },
  { click: [28, 10], key: [14, 12] },
];

test('a ground click or a movement key stops chasing the target; the target stays (#76)', async ({
  page,
}, testInfo) => {
  const spots = SPOTS[(testInfo.retry + testInfo.repeatEachIndex) % SPOTS.length];
  if (spots === undefined) throw new Error('no spots');
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/?name=fighter');
  await expect(app(page)).toHaveAttribute('data-state', 'playing', { timeout: 30_000 });
  // The target frame (a HUD panel) names the target's entity ID.
  const target = async () => (await page.locator('[data-panel="combat:target"]').getAttribute('data-target')) ?? '';

  // Open road five tiles west of each spot, away from the other tests' spots; full health.
  expect(cli('admin', 'stats:set', 'fighter', 'health', '1000')).toMatchObject({ ok: true });
  const [x = 0, y = 0] = await teleport(page, ...spots.click);
  const first = spawnLurker(x + 1, y);
  await clickTile(page, first.x, first.y);
  await expect.poll(target, { timeout: 5_000 }).toBe(first.id);

  // Walk five tiles west and stay there; the lurker stays the target.
  await clickTile(page, x - 5, y);
  await expect.poll(() => at(page), { timeout: 10_000 }).toEqual([x - 5, y]);
  await page.waitForTimeout(2_000);
  expect(await at(page)).toEqual([x - 5, y]);
  expect(await target()).toBe(first.id);

  // A movement key: another lurker elsewhere, target it, then walk west with A.
  const [x2 = 0, y2 = 0] = await teleport(page, ...spots.key);
  const second = spawnLurker(x2 + 1, y2);
  await clickTile(page, second.x, second.y);
  await expect.poll(target, { timeout: 5_000 }).toBe(second.id);
  const before = await at(page);
  await page.keyboard.down('KeyA');
  await page.waitForTimeout(700);
  await page.keyboard.up('KeyA');
  await settle(page);
  const stopped = await at(page);
  expect(stopped[0]).toBeLessThan(before[0] ?? 0);
  await page.waitForTimeout(2_000);
  expect(await at(page)).toEqual(stopped);
  expect(errors).toEqual([]);
});
