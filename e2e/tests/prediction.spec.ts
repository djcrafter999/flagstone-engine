import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';

/**
 * Optimistic movement with 300 ms of simulated round-trip
 * latency (`?lag=300`: the dev server delays this page's frames):
 * the player starts moving on screen right away, long before the server's
 * answer could arrive, and ends on the server's tile without jumping back.
 */
const app = (page: Page) => page.locator('#app');

/**
 * The drawn player must move within this many animation frames of the input. Counted in frames, not
 * milliseconds: one slow frame of software WebGL on a busy CI runner took a predicted step past any
 * sensible time limit. The step must also be drawn before the server's answer arrives.
 */
const PREDICTED_WITHIN_FRAMES = 4;

interface Timings {
  /** Animation frames from the input to the first drawn movement. */
  frames?: number;
  /** Milliseconds from the input to the first drawn movement, and to the server's new tile. */
  drawn?: number;
  server?: number;
}

/** Records, in the page, when the drawn and the server positions first change after the next key press or click. */
async function watch(page: Page): Promise<void> {
  await page.evaluate(() => {
    const el = document.querySelector('#app') as HTMLElement;
    // An object of its own for each call: the listeners of an earlier one go on writing to theirs.
    const seen: Timings & { input?: number } = {};
    (window as unknown as { tw: Timings }).tw = seen;
    let frame = 0;
    const count = () => {
      if (seen.input !== undefined) frame++;
      if (seen.server === undefined) requestAnimationFrame(count);
    };
    requestAnimationFrame(count);
    const drawn0 = el.dataset.selfDrawn;
    const server0 = el.dataset.self;
    const mark = () => {
      seen.input ??= performance.now();
    };
    window.addEventListener('keydown', mark, { capture: true, once: true });
    window.addEventListener('pointerdown', mark, { capture: true, once: true });
    new MutationObserver(() => {
      if (seen.input === undefined) return;
      if (seen.drawn === undefined && el.dataset.selfDrawn !== drawn0) {
        seen.drawn = performance.now() - seen.input;
        seen.frames = frame;
      }
      if (seen.server === undefined && el.dataset.self !== server0) seen.server = performance.now() - seen.input;
    }).observe(el, { attributes: true, attributeFilter: ['data-self-drawn', 'data-self'] });
  });
}

async function timings(page: Page): Promise<Timings> {
  return page.evaluate(() => (window as unknown as { tw: Timings }).tw);
}

/** The step was drawn at once and before the server's answer: it is the client's own prediction. */
function expectPredicted(t: Timings, what: string): void {
  const seen = `after the ${what}: drawn moved after ${t.frames} frames, ${t.drawn} ms; server tile after ${t.server} ms`;
  expect(t.frames, seen).toBeLessThanOrEqual(PREDICTED_WITHIN_FRAMES);
  expect(t.drawn, seen).toBeLessThan(t.server ?? 0);
}

/** Runs an admin command on the starter's dev server. */
function admin(...args: string[]): unknown {
  const out = execFileSync(
    'node',
    ['packages/cli/dist/bin.js', 'admin', ...args, '--dir', 'examples/starter', '--json'],
    { cwd: join(import.meta.dirname, '../..'), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
  );
  return JSON.parse(out);
}

const tile = async (page: Page, attr: 'data-self' | 'data-self-drawn') =>
  ((await app(page).getAttribute(attr)) ?? '').split(',').map((v) => Math.round(Number(v)));

test('with 300 ms of latency the player moves at once and settles on the server tile', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/?name=laggy&lag=300');
  await expect(app(page)).toHaveAttribute('data-state', 'playing', { timeout: 30_000 });
  await expect(app(page)).toHaveAttribute('data-self-drawn', /\d/);

  // Row 11 east of the square is open road, out of the wandering mayor's reach (y <= 9):
  // a walker on the next tile would rightly stop the client from predicting.
  expect(admin('teleport', 'laggy', '12', '11')).toMatchObject({ ok: true });
  await expect(app(page)).toHaveAttribute('data-self', '12,11', { timeout: 5_000 });
  await page.waitForTimeout(500);

  // A key tap: one tile, drawn at once, the server's tile follows a round trip later.
  const [x, y] = await tile(page, 'data-self');
  await watch(page);
  await page.keyboard.down('KeyD');
  await page.waitForTimeout(30);
  await page.keyboard.up('KeyD');
  await expect.poll(() => tile(page, 'data-self'), { timeout: 5_000 }).toEqual([(x ?? 0) + 1, y]);
  await page.waitForTimeout(600);
  const tap = await timings(page);
  const why = await app(page).getAttribute('data-prediction');
  expectPredicted(tap, 'key');
  expect(why).toBe('predicted');
  expect(tap.server ?? 0).toBeGreaterThan(150);
  expect(await tile(page, 'data-self-drawn')).toEqual([(x ?? 0) + 1, y]);

  // Click-to-move two tiles away: the first step is predicted too.
  const [cx, cy] = await tile(page, 'data-self');
  const box = await page.locator('#app > canvas').boundingBox();
  if (box === null) throw new Error('no canvas');
  await watch(page);
  // The camera centres the player; the starter's tiles are 32 px at the test's window size.
  await page.mouse.click(box.x + box.width / 2 + 2 * 32, box.y + box.height / 2);
  await expect.poll(() => tile(page, 'data-self'), { timeout: 5_000 }).toEqual([(cx ?? 0) + 2, cy]);
  const click = await timings(page);
  expectPredicted(click, 'click');
  await page.waitForTimeout(600);
  expect(await tile(page, 'data-self-drawn')).toEqual([(cx ?? 0) + 2, cy]);
  expect(errors).toEqual([]);
});
