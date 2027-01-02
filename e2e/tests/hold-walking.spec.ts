import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { cpSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';

/**
 * A module keeps the player in place (`ctx.canStep`, `ctx.holdWalking`), and
 * so do a status that prevents moving and death: with a key held down or a
 * click, the player is never drawn off its tile, without delay and with 150 ms.
 * Runs a small game of its own: the template's town with combat, skills and a
 * module that has a rope and a hold the test starts and ends.
 */
const root = join(import.meta.dirname, '../..');
const template = join(root, 'examples/template');
const game = join(root, 'e2e/.tmp/hold-walking-game');
const cli = join(root, 'packages/cli/dist/bin.js');
const PORT = 5189;
const app = (page: Page) => page.locator('#app');
test.use({ baseURL: `http://127.0.0.1:${PORT}` });

const CONFIG = `import { combat } from '@flagstone-engine/combat';
import { defineGame } from '@flagstone-engine/schema';
import { skills } from '@flagstone-engine/skills';
import { stats } from '@flagstone-engine/stats';

export default defineGame({
  id: 'mygame',
  name: 'Hold',
  version: '0.1.0',
  tileSize: 32,
  startMap: 'mygame:town',
  startPosition: { x: 6, y: 9 },
  player: { sprite: 'mygame:character', speedMs: 200 },
  modules: [[stats, {}], [combat, { respawn: { delayMs: 4000 } }], [skills, {}]],
});
`;

/** The rope: nobody gets east of column 12. */
const SERVER = `import { defineServer } from '@flagstone-engine/server';
import { MoveToIntent, Position, StepIntent } from '@flagstone-engine/sim';
import { leashModule } from './shared.ts';

export const leash = defineServer(leashModule, (ctx) => {
  ctx.guard(StepIntent, (instance, entity, { dir }) =>
    dir === 'east' && (instance.entities.get(entity, Position)?.x ?? 0) >= 12 ? 'rope' : undefined,
  );
  ctx.guard(MoveToIntent, (_instance, _entity, { x }) => (x > 12 ? 'rope' : undefined));
  return {};
});
`;
const CLIENT = `import { defineClient } from '@flagstone-engine/client';
import { leashModule } from './shared.ts';

export const leash = defineClient(leashModule, (ctx) => {
  ctx.canStep((_from, to) => to.x <= 12);
  Object.assign(window, { holdWalking: ctx.holdWalking });
  return {};
});
`;

let server: ChildProcess;
test.beforeAll(async () => {
  rmSync(game, { recursive: true, force: true });
  mkdirSync(join(game, 'content/maps'), { recursive: true });
  for (const part of ['package.json', 'content/sprites', 'content/tilesets', 'content/maps/town'])
    cpSync(join(template, part), join(game, part), { recursive: true });
  // The town's people and doors belong to modules this game leaves out.
  writeFileSync(join(game, 'content/maps/town/entities.json'), '[]\n');
  mkdirSync(join(game, 'content/statuses'));
  writeFileSync(
    join(game, 'content/statuses/stunned.json'),
    JSON.stringify({ name: 'Stunned', durationMs: 3000, prevents: ['move'] }),
  );
  writeFileSync(
    join(game, 'content/statuses/doomed.json'),
    JSON.stringify({ name: 'Doomed', durationMs: 3000, periodic: { everyMs: 100, damage: 100_000 } }),
  );
  writeFileSync(join(game, 'flagstone.config.ts'), CONFIG);
  symlinkSync(realpathSync(join(template, 'node_modules')), join(game, 'node_modules'), 'dir');
  execFileSync('node', [cli, 'module', 'new', 'leash', '--dir', game]);
  writeFileSync(join(game, 'modules/leash/server.ts'), SERVER);
  writeFileSync(join(game, 'modules/leash/client.ts'), CLIENT);
  server = spawn('node', [cli, 'dev', game, '--port', String(PORT), '--db', ':memory:'], {
    cwd: root,
    stdio: 'ignore',
  });
  const up = () =>
    fetch(`http://127.0.0.1:${PORT}/health`).then(
      (r) => r.ok,
      () => false,
    );
  await expect.poll(up, { timeout: 30_000 }).toBe(true);
});
test.afterAll(() => {
  server.kill('SIGTERM');
});

function admin(...args: string[]): void {
  execFileSync('node', [cli, 'admin', ...args, '--dir', game, '--json'], { cwd: root, stdio: 'ignore' });
}

/** Logs in and stands the player on a tile of the open rows in the south of the town. */
async function enter(page: Page, name: string, lag: number, x: number): Promise<void> {
  await page.goto(`/?name=${name}&lag=${lag}`);
  await expect(app(page)).toHaveAttribute('data-state', 'playing', { timeout: 30_000 });
  await stand(page, name, x);
}

async function stand(page: Page, name: string, x: number): Promise<void> {
  admin('teleport', name, String(x), '11');
  await expect(app(page)).toHaveAttribute('data-self', `${x},11`);
  await expect(app(page)).toHaveAttribute('data-self-drawn', `${x}.00,11.00`);
}

/** Starts to note every place the player is drawn at; the returned function ends it and gives them. */
async function drawnPlaces(page: Page): Promise<() => Promise<string[]>> {
  await page.evaluate(() => {
    const el = document.querySelector('#app') as HTMLElement;
    const seen = new Set<string>();
    Object.assign(window, { places: seen });
    const look = () => {
      seen.add(el.dataset.selfDrawn ?? '');
      if ((window as unknown as { places: Set<string> }).places === seen) requestAnimationFrame(look);
    };
    look();
  });
  return () =>
    page.evaluate(() => {
      const w = window as unknown as { places: Set<string> | null };
      const all = [...(w.places ?? [])];
      w.places = null;
      return all;
    });
}

/** Clicks the tile `dx` tiles east of the player: the camera centres it, and tiles are 32 px at this size. */
async function clickEast(page: Page, dx: number): Promise<void> {
  const box = await page.locator('#app > canvas').boundingBox();
  if (box === null) throw new Error('no canvas');
  await page.mouse.click(box.x + box.width / 2 + dx * 32, box.y + box.height / 2);
}

const hold = (page: Page, resume?: 'walk' | 'press') =>
  page.evaluate((r) => {
    const w = window as unknown as { holdWalking(o?: { resume?: string }): () => void; endHold: () => void };
    w.endHold = r === undefined ? w.holdWalking() : w.holdWalking({ resume: r });
  }, resume);
const endHold = (page: Page) => page.evaluate(() => (window as unknown as { endHold(): void }).endHold());
const column = async (page: Page) => Number(((await app(page).getAttribute('data-self')) ?? '').split(',')[0]);

function stopsCleanly(lag: number, x = 3): void {
  test(`stopping at any moment of a walk never draws a step back (${lag} ms)`, async ({ page }) => {
    const name = `stopper${lag}`;
    await enter(page, name, lag, x);
    // Half the times a hold ends the walk, half the times the key comes up.
    const back = await page.evaluate(async () => {
      const el = document.querySelector('#app') as HTMLElement;
      const w = window as unknown as { holdWalking(o: { resume: string }): () => void };
      const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
      const key = (type: string, code: string) => window.dispatchEvent(new KeyboardEvent(type, { code }));
      const found: string[] = [];
      for (let i = 0; i < 16; i++) {
        const [code, way] = i % 4 < 2 ? ['KeyD', 1] : ['KeyA', -1];
        let last = Number.parseFloat(el.dataset.selfDrawn ?? '');
        let on = true;
        const look = () => {
          const at = Number.parseFloat(el.dataset.selfDrawn ?? '');
          // The server's timing can still move a step by a pixel or two.
          if ((at - last) * way < -0.1) found.push(`${i}: ${last} to ${at}`);
          last = at;
          if (on) requestAnimationFrame(look);
        };
        look();
        key('keydown', code);
        await wait(210 + i * 13);
        const end = i % 2 === 0 ? w.holdWalking({ resume: 'press' }) : undefined;
        if (end === undefined) key('keyup', code);
        await wait(900);
        end?.();
        key('keyup', code);
        on = false;
      }
      return found;
    });
    expect(back).toEqual([]);
  });
}

for (const lag of [0, 150]) {
  test(`a step that a module refuses is not drawn (${lag} ms)`, async ({ page }) => {
    const name = `roped${lag}`;
    await enter(page, name, lag, 12);
    const places = await drawnPlaces(page);
    await page.keyboard.down('KeyD');
    await page.waitForTimeout(1500);
    await page.keyboard.up('KeyD');
    await clickEast(page, 3);
    await page.waitForTimeout(700);
    expect(await places()).toEqual(['12.00,11.00']);
    await expect(app(page)).toHaveAttribute('data-self', '12,11');
    // The other way is open.
    await page.keyboard.press('KeyA');
    await expect(app(page)).toHaveAttribute('data-self', '11,11');
  });

  test(`a hold stops keys and clicks, and says what a held key does after it (${lag} ms)`, async ({ page }) => {
    const name = `held${lag}`;
    await enter(page, name, lag, 3);
    await hold(page);
    const places = await drawnPlaces(page);
    await clickEast(page, 3);
    // A tap during the hold is not kept for later.
    await page.keyboard.press('KeyA');
    await page.keyboard.down('KeyD');
    await page.waitForTimeout(1000);
    expect(await places()).toEqual(['3.00,11.00']);
    await endHold(page);
    await expect.poll(() => column(page)).toBeGreaterThan(4);

    // A hold in the middle of a walk: the step in progress ends on its tile and none follows.
    await hold(page, 'press');
    await page.waitForTimeout(600 + 2 * lag);
    const x = await column(page);
    const still = await drawnPlaces(page);
    await page.waitForTimeout(300);
    await endHold(page);
    // Playwright sends a second `down` as the key's repeat.
    await page.keyboard.down('KeyD');
    await page.waitForTimeout(500);
    expect(await still()).toEqual([`${x}.00,11.00`]);
    await page.keyboard.up('KeyD');
    await page.keyboard.down('KeyD');
    await expect.poll(() => column(page)).toBeGreaterThan(x);
    await page.keyboard.up('KeyD');
  });

  stopsCleanly(lag);

  test(`a stunned or dead player is drawn in place (${lag} ms)`, async ({ page }) => {
    const name = `stunned${lag}`;
    await enter(page, name, lag, 3);
    admin('skills:status', name, 'mygame:stunned');
    await page.waitForTimeout(100 + lag);
    let places = await drawnPlaces(page);
    await page.keyboard.down('KeyD');
    await page.waitForTimeout(1000);
    expect(await places()).toEqual(['3.00,11.00']);
    // The key is still down when the status ends.
    await expect.poll(() => column(page), { timeout: 10_000 }).toBeGreaterThan(3);
    await page.keyboard.up('KeyD');

    await stand(page, name, 3);
    admin('skills:status', name, 'mygame:doomed');
    await page.waitForTimeout(300 + lag);
    places = await drawnPlaces(page);
    await page.keyboard.down('KeyD');
    await page.waitForTimeout(1000);
    await page.keyboard.up('KeyD');
    expect(await places()).toEqual(['3.00,11.00']);
  });
}

// A round trip longer than a step: held steps are sent before the answers.
// It starts further east: the player of the test before stays in the world for some seconds.
stopsCleanly(300, 7);
