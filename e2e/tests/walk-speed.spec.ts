import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { cpSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';

/**
 * A held key walks at the player's speed, also when the answers of the server take longer than a step.
 * Runs a small game of its own: one open field, no modules.
 */
const root = join(import.meta.dirname, '../..');
const template = join(root, 'examples/template');
const game = join(root, 'e2e/.tmp/walk-speed-game');
const cli = join(root, 'packages/cli/dist/bin.js');
const PORT = 5188;
const app = (page: Page) => page.locator('#app');
test.use({ baseURL: `http://127.0.0.1:${PORT}` });

const CONFIG = `import { defineGame } from '@flagstone-engine/schema';

export default defineGame({
  id: 'mygame',
  name: 'Field',
  version: '0.1.0',
  tileSize: 32,
  startMap: 'mygame:field',
  startPosition: { x: 3, y: 3 },
  player: { sprite: 'mygame:character', speedMs: 200 },
  modules: [],
});
`;

let server: ChildProcess;
test.beforeAll(async () => {
  rmSync(game, { recursive: true, force: true });
  mkdirSync(join(game, 'content'), { recursive: true });
  for (const part of ['package.json', 'content/sprites', 'content/tilesets'])
    cpSync(join(template, part), join(game, part), { recursive: true });
  writeFileSync(join(game, 'flagstone.config.ts'), CONFIG);
  symlinkSync(realpathSync(join(template, 'node_modules')), join(game, 'node_modules'), 'dir');
  execFileSync('node', [cli, 'map', 'new', 'field', '--size', '60x30', '--fill', 'placeholder/0', '--dir', game]);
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

/** Holds keys one after another, each for `ms`; gives the times of the tiles, and jumps of the drawn player. */
const walk = (page: Page, keys: readonly (readonly [code: string, ms: number])[]) =>
  page.evaluate(async (list) => {
    const el = document.querySelector('#app') as HTMLElement;
    const key = (type: string, code: string) => window.dispatchEvent(new KeyboardEvent(type, { code }));
    const drawn = () => (el.dataset.selfDrawn ?? '').split(',').map(Number);
    const tiles: number[] = [];
    let tile = el.dataset.self;
    const observer = new MutationObserver(() => {
      if (el.dataset.self !== tile) tiles.push(performance.now());
      tile = el.dataset.self;
    });
    observer.observe(el, { attributes: true, attributeFilter: ['data-self'] });
    const jumps: string[] = [];
    let [last, lastAt] = [drawn(), performance.now()];
    let on = true;
    const look = () => {
      const [now, at] = [drawn(), performance.now()];
      const moved = Math.hypot((now[0] ?? 0) - (last[0] ?? 0), (now[1] ?? 0) - (last[1] ?? 0));
      // A slow frame moves further; a tenth of a tile is the server's timing.
      if (moved > (at - lastAt) / 200 + 0.3) jumps.push(`${last.join()} to ${now.join()}`);
      [last, lastAt] = [now, at];
      if (on) requestAnimationFrame(look);
    };
    look();
    for (const [code, ms] of list) {
      key('keydown', code);
      await new Promise((r) => setTimeout(r, ms));
      key('keyup', code);
    }
    await new Promise((r) => setTimeout(r, 1500));
    on = false;
    observer.disconnect();
    return { tiles, jumps, drawn: drawn().map(Math.round).join(), self: el.dataset.self };
  }, keys);

const enter = async (page: Page, name: string, lag: number): Promise<void> => {
  await page.goto(`/?name=${name}&lag=${lag}`);
  await expect(app(page)).toHaveAttribute('data-state', 'playing', { timeout: 30_000 });
};

for (const lag of [0, 200, 400]) {
  test(`a held key walks a tile in 200 ms with a round trip of ${lag} ms`, async ({ page }) => {
    await enter(page, `walker${lag}`, lag);
    const { tiles, jumps, drawn, self } = await walk(page, [['KeyD', 4000]]);
    // The first tiles are the start: the client learns the round trip there.
    const perTile = ((tiles.at(-1) ?? 0) - (tiles[4] ?? 0)) / (tiles.length - 5);
    expect(perTile).toBeGreaterThan(190);
    expect(perTile).toBeLessThan(215);
    expect(jumps).toEqual([]);
    expect(drawn).toBe(self);
  });

  test(`turns and taps are walked as they are drawn with a round trip of ${lag} ms`, async ({ page }) => {
    await enter(page, `turner${lag}`, lag);
    const turns = ['KeyD', 'KeyS', 'KeyD', 'KeyW', 'KeyD', 'KeyS', 'KeyA'].map((k, i) => [k, 330 + i * 70] as const);
    const { jumps, drawn, self } = await walk(page, [...turns, ['KeyD', 30]]);
    expect(jumps).toEqual([]);
    expect(drawn).toBe(self);
  });
}
