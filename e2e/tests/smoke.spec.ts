import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import { PNG } from 'pngjs';

function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  return errors;
}

/** Number of distinct colours in a screenshot of the game canvas. */
async function canvasColours(page: Page): Promise<number> {
  const png = PNG.sync.read(await page.locator('#app > canvas').screenshot());
  const colours = new Set<number>();
  for (let i = 0; i < png.data.length; i += 4 * 7) {
    colours.add(((png.data[i] ?? 0) << 16) | ((png.data[i + 1] ?? 0) << 8) | (png.data[i + 2] ?? 0));
  }
  return colours.size;
}

const app = (page: Page) => page.locator('#app');
/**
 * How long a page may take from load (or reload, or Play) to playing. A page opened next to others on a
 * busy 2-core CI runner has taken more than 5 s, Playwright's default (#23).
 */
const PAGE_LOAD = { timeout: 30_000 };
/** Whether nothing stands on a tile of the starter's town (asks the running dev server). */
function emptyTile(x: number, y: number): boolean {
  const out = execFileSync(
    'node',
    ['packages/cli/dist/bin.js', 'inspect', 'at', String(x), String(y), '--dir', 'examples/starter', '--json'],
    { cwd: join(import.meta.dirname, '../..'), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
  );
  return (JSON.parse(out) as { result: { entities: unknown[] } }).result.entities.length === 0;
}
/** NPCs of the starter (npc module); everything else with a name is a player. */
const NPCS = new Set(['Rat', 'Cave Lurker', 'Mayor Hilde', 'Trader Bram', 'Guildmaster Orla']);
/** Waits until the page draws exactly `n` player characters (others' characters linger 5 s after they leave). */
const expectPlayers = (page: Page, n: number, timeout = 10_000) =>
  expect
    .poll(
      async () =>
        ((await app(page).getAttribute('data-names')) ?? '').split(',').filter((x) => x !== '' && !NPCS.has(x)).length,
      {
        timeout,
      },
    )
    .toBe(n);

test('the client loads and renders a non-blank canvas (M1 acceptance)', async ({ page }) => {
  const errors = collectErrors(page);
  await page.goto('/?name=smoke');
  // Often the first page of the run: a cold server and browser on a busy CI runner can take seconds.
  await expect(app(page)).toHaveAttribute('data-state', 'playing', PAGE_LOAD);
  await expectPlayers(page, 1);
  // A screenshot of the canvas can take seconds on a busy 2-core CI runner (SwiftShader at a few
  // frames per second): on flagstone-engine CI for 1.1.3 not one capture finished within
  // Playwright's default 5 s, four times in a row (#88).
  await expect.poll(() => canvasColours(page), PAGE_LOAD).toBeGreaterThan(20);
  expect(errors).toEqual([]);
});

// The browser tests share one server, which lets an address register only
// ten accounts an hour, so this test plays the M1 test's character.
test('talking to the mayor gives a quest the tracker shows; the hotbar casts; the trader opens a shop (M6)', async ({
  page,
}) => {
  const errors = collectErrors(page);
  await page.goto('/?name=smoke');
  await expect(app(page)).toHaveAttribute('data-state', 'playing', PAGE_LOAD);
  // The mayor stands within a tile of (14, 8). Walk to (14, 9), then talk.
  const at = async () => ((await app(page).getAttribute('data-self')) ?? '').split(',').map(Number);
  // Up to ~7 s: a character of a parallel test may linger (5 s) in the way.
  for (let i = 0; i < 16 && (await at())[0] !== 14; i++) {
    const [x = 0] = await at();
    const key = x < 14 ? 'KeyD' : 'KeyA';
    await page.keyboard.down(key);
    await page.waitForTimeout(30);
    await page.keyboard.up(key);
    await page.waitForTimeout(400);
  }
  await page.keyboard.press('KeyE');
  const window = page.locator('[data-panel="dialogue:window"]');
  await expect(window).toBeVisible();
  await expect(window).toContainText('Mayor Hilde');
  await expect(window).toContainText('Welcome to town, smoke.');
  // A double click answers this question only, not also the one it leads to (#219).
  await window.getByRole('button', { name: '1. I can help with rats.' }).dblclick();
  await expect(window).toContainText('Splendid! They live in the meadows');
  const tracker = page.locator('[data-panel="quests:tracker"]');
  await expect(tracker).toContainText('A Rat Problem');
  await expect(tracker).toContainText('Kill Rat 0/2');
  await window.getByRole('button', { name: '1. Goodbye' }).click();
  await expect(window).toBeHidden();
  await page.keyboard.press('KeyL');
  await expect(page.locator('[data-panel="quests:log"]')).toContainText('Mayor Hilde wants the meadow rats');
  // The hotbar holds the starting skills; 2 casts Mend, with a cast bar.
  const hotbar = page.locator('[data-panel="skills:hotbar"]');
  await expect(hotbar.locator('[data-slot="0"]')).toHaveAttribute('data-skill', 'starter:firebolt');
  await page.keyboard.press('Digit2');
  await expect(page.locator('[data-panel="skills:castbar"]')).toContainText('Mend');
  // Trader Bram stands at (10, 8): walk west until next to him (row 8 or 9), talk, open his shop.
  const besideTrader = async () => {
    const [x = 0, y = 0] = await at();
    return Math.max(Math.abs(x - 10), Math.abs(y - 8)) === 1;
  };
  for (let i = 0; i < 16 && !(await besideTrader()); i++) {
    const [x = 0] = await at();
    const key = x <= 10 ? 'KeyD' : 'KeyA';
    await page.keyboard.down(key);
    await page.waitForTimeout(30);
    await page.keyboard.up(key);
    await page.waitForTimeout(400);
  }
  expect(await besideTrader(), `next to the trader at (10, 8), not at ${(await at()).join(',')}`).toBe(true);
  await page.keyboard.press('KeyE');
  await expect(window).toContainText('Trader Bram');
  await window.getByRole('button', { name: '1. Show me your goods.' }).click();
  await expect(window).toBeHidden();
  const shop = page.locator('[data-panel="shops:window"]');
  await expect(shop).toContainText("Bram's Goods");
  await expect(shop.locator('[data-stock="0"]')).toContainText('Healing Potion: 8');
  if (process.env.TW_SHOT !== undefined) await page.screenshot({ path: process.env.TW_SHOT });
  // The development login first tries to register the existing account (409).
  expect(errors.filter((e) => !e.includes('409'))).toEqual([]);
});

/**
 * Waits until the page plays again. The character lingers for 5 s
 * (playwright.config.ts) and resumes by itself; a slow CI runner can need
 * longer than that, and then the page is right to show the lobby (#142).
 */
async function backInTheWorld(page: Page): Promise<void> {
  await expect(app(page)).toHaveAttribute('data-state', /^(playing|lobby)$/, PAGE_LOAD);
  if ((await app(page).getAttribute('data-state')) === 'lobby')
    await page.getByRole('dialog', { name: 'Characters' }).getByRole('button', { name: 'Play' }).click();
  await expect(app(page)).toHaveAttribute('data-state', 'playing', PAGE_LOAD);
}

test('register, create a character and play; a reload skips the login; a wrong password is explained (M3)', async ({
  page,
}, testInfo) => {
  const errors = collectErrors(page);
  // The server keeps accounts between attempts: a retry registers its own.
  const username = `typed${testInfo.retry}`;
  const character = testInfo.retry === 0 ? 'Typer' : 'Typist';
  await page.goto('/');
  await page.getByRole('button', { name: 'New here? Create an account' }).click();
  await page.getByLabel('Username').fill(username);
  await page.getByLabel('Password').fill('short');
  await page.getByRole('button', { name: 'Create account' }).click();
  // The browser's own validation keeps a short password from being sent.
  await expect(page.getByRole('dialog', { name: 'Characters' })).toHaveCount(0);
  await page.getByLabel('Password').fill('long enough password');
  await page.getByRole('button', { name: 'Create account' }).click();
  const characters = page.getByRole('dialog', { name: 'Characters' });
  await expect(characters).toContainText('No characters yet');
  await expect(app(page)).toHaveAttribute('data-state', 'lobby');
  await page.getByPlaceholder('New character name').fill(character);
  await page.getByRole('button', { name: 'Create' }).click();
  await expect(characters.getByRole('listitem')).toContainText(character);
  await characters.getByRole('button', { name: 'Play' }).click();
  await expect(app(page)).toHaveAttribute('data-state', 'playing', PAGE_LOAD);
  await expect(page.locator('.tw-status')).toContainText(`Playing as ${character}`);
  await expect(characters).toHaveCount(0);

  // The token is remembered: a reload resumes (the character lingers) without a login.
  await page.reload();
  await backInTheWorld(page);
  await expect(page.getByRole('form', { name: 'Log in' })).toHaveCount(0);

  // Without the token, the login form is back; a wrong password is explained.
  await page.evaluate(() => window.localStorage.clear());
  await page.reload();
  await page.getByLabel('Username').fill(username);
  await page.getByLabel('Password').fill('wrong password!');
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page.getByRole('alert')).toHaveText('Wrong username or password.');
  await page.getByLabel('Password').fill('long enough password');
  await page.getByRole('button', { name: 'Log in' }).click();
  await backInTheWorld(page);
  expect(errors.filter((e) => !e.includes('401'))).toEqual([]);
});

test('two tabs see each other; keys and clicks move the player', async ({ browser }) => {
  const context = await browser.newContext();
  const a = await context.newPage();
  const b = await context.newPage();
  const errors = [...collectErrors(a), ...collectErrors(b)];
  await a.goto('/?name=tab_a');
  await expect(app(a)).toHaveAttribute('data-state', 'playing', PAGE_LOAD);
  // Characters of earlier tests linger for 5 s (--linger-ms in the config; a reload on a slow CI runner
  // takes more than 2 s, and the M3 test's reload must find its character still there).
  await expectPlayers(a, 1, 10_000);
  await b.goto('/?name=tab_b');
  // A second page loading next to a running one can take over 10 s on a busy CI runner.
  await expect(app(b)).toHaveAttribute('data-state', 'playing', PAGE_LOAD);
  await expectPlayers(b, 2);
  await expectPlayers(a, 2);

  const start = await app(a).getAttribute('data-self');
  // Walk away from tab B's player, which may stand next to tab A's.
  const [ax = 0, ay = 0] = (start ?? '').split(',').map(Number);
  const [bx, by] = ((await app(b).getAttribute('data-self')) ?? '').split(',').map(Number);
  const key =
    (
      [
        ['KeyS', 0, 1],
        ['KeyW', 0, -1],
        ['KeyD', 1, 0],
        ['KeyA', -1, 0],
      ] as const
    ).find(([, dx, dy]) => ax + dx !== bx || ay + dy !== by)?.[0] ?? 'KeyS';
  await a.bringToFront();
  await a.keyboard.down(key);
  await expect(app(a)).not.toHaveAttribute('data-self', start ?? '');
  await a.keyboard.up(key);

  // Click two tiles beside tab B's player: the camera centres on it, and the
  // starter's 32 px tiles draw at zoom 1 in the default 1280x720 viewport.
  // Pick a side with nobody on the tile: a click on an NPC talks to it instead of walking.
  const before = (await app(b).getAttribute('data-self'))?.split(',').map(Number) ?? [];
  const [bx0 = 0, by0 = 0] = before;
  const dx = [-2, 2].find((d) => emptyTile(bx0 + d, by0)) ?? -2;
  const box = await b.locator('#app > canvas').boundingBox();
  if (box === null) throw new Error('no canvas');
  await b.bringToFront();
  await b.mouse.click(box.x + box.width / 2 + dx * 32, box.y + box.height / 2);
  await expect(app(b)).toHaveAttribute('data-self', `${bx0 + dx},${by0}`);
  await expectPlayers(b, 2);
  expect(errors).toEqual([]);
  await context.close();
});

test('a short key tap moves exactly one tile; holding keeps walking', async ({ page }) => {
  await page.goto('/?name=tapper');
  await expect(app(page)).toHaveAttribute('data-state', 'playing', PAGE_LOAD);
  // Lingering characters of earlier tests could stand in the way; wait until they are gone.
  await expectPlayers(page, 1, 10_000);
  const at = async () => ((await app(page).getAttribute('data-self')) ?? '').split(',').map(Number);
  const [x, y] = await at();
  for (const holdMs of [20, 100]) {
    const before = await at();
    await page.keyboard.down('KeyS');
    await page.waitForTimeout(holdMs);
    await page.keyboard.up('KeyS');
    // Wait for the server's tile rather than a fixed time (a starved runner's round trip can be slow),
    // then make sure no second step follows.
    const oneTile = [before[0], (before[1] ?? 0) + 1];
    await expect.poll(at, { message: `tap of ${holdMs} ms`, timeout: 5_000 }).toEqual(oneTile);
    await page.waitForTimeout(600);
    expect(await at(), `tap of ${holdMs} ms`).toEqual(oneTile);
  }
  // Hold for about five steps (4 server ticks of 50 ms each) and expect
  // continuous walking: a step for every 4 ticks the server ran while the
  // key was down, counted from the first step's start tick, so a slow
  // machine (whose server runs fewer ticks) is not mistaken for a pause.
  // The tile changes are timed in the page so a failure shows where time went.
  await page.evaluate(() => {
    const el = document.querySelector('#app') as HTMLElement;
    const t0 = performance.now();
    const log: string[] = [];
    const before = el.dataset.stepTick;
    const w = window as unknown as { twLog: string[]; twFirstStep?: string };
    w.twLog = log;
    new MutationObserver(() => {
      log.push(`${Math.round(performance.now() - t0)}ms ${el.dataset.self}`);
      if (w.twFirstStep === undefined && el.dataset.stepTick !== before) w.twFirstStep = el.dataset.stepTick;
    }).observe(el, { attributes: true, attributeFilter: ['data-self', 'data-step-tick'] });
  });
  await page.keyboard.down('KeyD');
  await page.waitForTimeout(1050);
  await page.keyboard.up('KeyD');
  const upTick = Number(await app(page).getAttribute('data-tick'));
  await page.waitForTimeout(600);
  const [x2, y2] = await at();
  const { timeline, firstStep } = await page.evaluate(() => {
    const w = window as unknown as { twLog: string[]; twFirstStep?: string };
    const log = w.twLog;
    return {
      timeline: log.filter((entry, i) => entry.split(' ')[1] !== log[i - 1]?.split(' ')[1]).join(', '),
      firstStep: Number(w.twFirstStep),
    };
  });
  expect(y2).toBe((y ?? 0) + 2);
  const frameMs = await app(page).getAttribute('data-frame-ms');
  const rtt = await app(page).getAttribute('data-rtt');
  // The next step is sent only once the last one is acknowledged, so when a round trip
  // takes longer than a step (a starved CI runner), steps come one per round trip.
  const ticksPerStep = Math.max(4, Math.ceil(Number(rtt ?? 0) / 50));
  const expected = Math.min(5, Math.floor((upTick - firstStep) / ticksPerStep));
  expect(
    (x2 ?? 0) - (x ?? 0),
    `tiles walked; server ticks ${firstStep}-${upTick}; positions over time: ${timeline}; last frame took ${frameMs} ms; slowest recent intent round trip ${rtt} ms`,
  ).toBeGreaterThanOrEqual(Math.max(2, expected));
});

test('roofs hide indoors, and stairs take the player to the upper floor (M2)', async ({ page }) => {
  const errors = collectErrors(page);
  await page.goto('/?name=roofer');
  await expect(app(page)).toHaveAttribute('data-state', 'playing', PAGE_LOAD);
  await expect(app(page)).toHaveAttribute('data-roof', 'shown');
  // Click tiles relative to the player: 32 px tiles at zoom 1, camera centred on the player.
  const clickTile = async (dx: number, dy: number): Promise<void> => {
    const box = await page.locator('#app > canvas').boundingBox();
    if (box === null) throw new Error('no canvas');
    await page.mouse.click(box.x + box.width / 2 + dx * 32, box.y + box.height / 2 + dy * 32);
  };
  const [x = 0, y = 0] = ((await app(page).getAttribute('data-self')) ?? '').split(',').map(Number);
  // Into the starter house through its door at (6, 7).
  await clickTile(5 - x, 5 - y);
  await expect(app(page)).toHaveAttribute('data-self', '5,5', { timeout: 15_000 });
  await expect(app(page)).toHaveAttribute('data-roof', 'hidden');
  await expect(app(page)).toHaveAttribute('data-floor', '0');
  expect(await canvasColours(page)).toBeGreaterThan(5);
  // Up the stairs at (7, 4); the roof on floor 2 stays hidden above the upper room.
  await clickTile(2, -1);
  await expect(app(page)).toHaveAttribute('data-floor', '1', { timeout: 15_000 });
  await expect(app(page)).toHaveAttribute('data-roof', 'hidden');
  // Back down and out of the door: the roof shows again.
  await clickTile(6 - 7, 9 - 4);
  await expect(app(page)).toHaveAttribute('data-self', '6,9', { timeout: 15_000 });
  await expect(app(page)).toHaveAttribute('data-floor', '0');
  await expect(app(page)).toHaveAttribute('data-roof', 'shown');
  expect(errors).toEqual([]);
});

test('after a dropped connection the client reconnects and resumes the same character (M3)', async ({ page }) => {
  // Keep a handle on the page's sockets so the test can cut the connection.
  await page.addInitScript(() => {
    const sockets: WebSocket[] = [];
    const Native = window.WebSocket;
    class Recorded extends Native {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols);
        sockets.push(this);
      }
    }
    Object.assign(window, { WebSocket: Recorded, __sockets: sockets });
  });
  await page.goto('/?name=dropper');
  await expect(app(page)).toHaveAttribute('data-state', 'playing', PAGE_LOAD);
  const self = await app(page).getAttribute('data-self');
  await page.evaluate(() => {
    const sockets = (window as unknown as { __sockets: WebSocket[] }).__sockets;
    sockets.at(-1)?.close();
  });
  await expect(app(page)).toHaveAttribute('data-state', 'connecting');
  await expect(app(page)).toHaveAttribute('data-state', 'playing', { timeout: 10_000 });
  // The same character, where it stood: resumed, not selected again.
  await expect(app(page)).toHaveAttribute('data-self', self ?? '');
  expect(await page.evaluate(() => (window as unknown as { __sockets: WebSocket[] }).__sockets.length)).toBe(2);
});

test('the character screen deletes after a second click, explains a taken name, and logs out (M3)', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'New here? Create an account' }).click();
  await page.getByLabel('Username').fill('deleter');
  await page.getByLabel('Password').fill('long enough password');
  await page.getByRole('button', { name: 'Create account' }).click();
  const characters = page.getByRole('dialog', { name: 'Characters' });
  for (const name of ['Keep', 'Drop', 'Typer']) {
    await page.getByPlaceholder('New character name').fill(name);
    await page.getByRole('button', { name: 'Create' }).click();
  }
  await expect(page.getByRole('alert')).toHaveText('The name Typer is taken.');
  await expect(characters.getByRole('listitem')).toHaveCount(2);
  const drop = characters.getByRole('listitem').filter({ hasText: 'Drop' });
  await drop.getByRole('button', { name: 'Delete' }).click();
  await expect(characters.getByRole('listitem')).toHaveCount(2);
  await drop.getByRole('button', { name: 'Really delete Drop?' }).click();
  await expect(characters.getByRole('listitem')).toHaveText([/Keep/]);
  await page.getByRole('button', { name: 'Log out' }).click();
  await expect(page.getByRole('form', { name: 'Log in' })).toContainText('You are logged out.');
  expect(await page.evaluate(() => window.localStorage.getItem('flagstone:token'))).toBeNull();
});

/** Runs an admin command on the starter's dev server. */
function admin(...args: string[]): unknown {
  const out = execFileSync(
    'node',
    ['packages/cli/dist/bin.js', 'admin', ...args, '--dir', 'examples/starter', '--json'],
    { cwd: join(import.meta.dirname, '../..'), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
  );
  return JSON.parse(out);
}

/** Mean brightness (0..255) of a 16 x 16 px patch at a tile offset from the player (32 px tiles, camera on the player). */
async function brightness(page: Page, dx: number, dy: number): Promise<number> {
  const canvas = page.locator('#app > canvas');
  const box = await canvas.boundingBox();
  if (box === null) throw new Error('no canvas');
  const png = PNG.sync.read(await canvas.screenshot());
  const scale = png.width / box.width;
  const cx = Math.round((box.width / 2 + dx * 32) * scale);
  const cy = Math.round((box.height / 2 + dy * 32) * scale);
  let sum = 0;
  let n = 0;
  for (let y = cy - 8; y < cy + 8; y++)
    for (let x = cx - 8; x < cx + 8; x++) {
      const i = (y * png.width + x) * 4;
      sum += ((png.data[i] ?? 0) + (png.data[i + 1] ?? 0) + (png.data[i + 2] ?? 0)) / 3;
      n++;
    }
  return sum / n;
}

/** Frames the night-in-rain test measures: enough for a p95, few enough for a runner that draws 1 frame a second. */
const MEASURED_FRAMES = 100;

/**
 * Frame times (ms, rounded) of the next `count` frames the client draws. The client writes `data-frame-ms` once
 * per frame; its own `data-frame-p95` covers the last 300 frames, which takes minutes to fill at 3 frames a second
 * (#86).
 */
function nextFrameTimes(page: Page, count: number): Promise<number[]> {
  return app(page).evaluate(
    (el, n) =>
      new Promise<number[]>((resolve) => {
        const times: number[] = [];
        const observer = new MutationObserver(() => {
          times.push(Number(el.getAttribute('data-frame-ms')));
          if (times.length < n) return;
          observer.disconnect();
          resolve(times);
        });
        observer.observe(el, { attributeFilter: ['data-frame-ms'] });
      }),
    count,
  );
}

test('at night in the rain the town is dark but lit by the campfire, and frames stay under 16 ms (M9)', async ({
  page,
}) => {
  // Software WebGL on CI runners draws slowly (3 frames a second in some release runs), so the measured
  // frames and the screenshots may take a while.
  test.setTimeout(180_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  /** Frames the client drew per second over `ms`. */
  const fps = async (ms: number): Promise<number> => {
    const frames = async () => Number((await app(page).getAttribute('data-frames')) ?? 0);
    const f0 = await frames();
    await page.waitForTimeout(ms);
    return Math.round(((await frames()) - f0) / (ms / 1000));
  };
  // The browser tests may register only ten accounts an hour from one address: this plays the M1 test's character.
  await page.goto('/?name=smoke&stats');
  await expect(app(page)).toHaveAttribute('data-state', 'playing', PAGE_LOAD);
  // By the campfire at (15, 21), with all four effect modules running.
  expect(admin('teleport', 'smoke', '14', '20')).toMatchObject({ ok: true });
  await expect(app(page)).toHaveAttribute('data-self', '14,20', { timeout: 10_000 });
  const modules = ((await app(page).getAttribute('data-modules')) ?? '').split(',');
  for (const id of ['lighting', 'particles', 'weather', 'audio']) expect(modules).toContain(id);

  try {
    expect(admin('lighting:time', '12:00')).toMatchObject({ ok: true });
    expect(admin('weather:set', 'clear', 'starter:town')).toMatchObject({ ok: true });
    await page.waitForTimeout(3500);
    // A meadow tile far from every light: (3, 28).
    const dayFar = await brightness(page, 3 - 14, 28 - 20);
    const dayFps = await fps(3000);

    expect(admin('lighting:time', '23:00')).toMatchObject({ ok: true });
    expect(admin('weather:set', 'starter:rain', 'starter:town')).toMatchObject({ ok: true });
    await page.waitForTimeout(3500);
    const nightFar = await brightness(page, 3 - 14, 28 - 20);
    const nightFire = await brightness(page, 1, 0);
    expect(nightFar, `day ${dayFar}, night ${nightFar}`).toBeLessThan(dayFar * 0.5);
    expect(nightFire, `by the fire ${nightFire}, far ${nightFar}`).toBeGreaterThan(nightFar * 2);
    await expect(page.locator('.tw-stats')).toContainText('p95');
    const nightFps = await fps(3000);
    const renderer = (await app(page).getAttribute('data-renderer')) ?? '?';
    const about = `renderer ${renderer}; frames per second: day ${dayFps}, night in rain ${nightFps}`;

    // Only frames drawn after the effects were on. How long they take to appear depends on the machine's software
    // WebGL; the time measured is the client's own work per frame.
    const times = (await nextFrameTimes(page, MEASURED_FRAMES)).sort((a, b) => a - b);
    const p95 = times[Math.ceil(times.length * 0.95) - 1];
    test.info().annotations.push({
      type: 'frame time',
      description: `p95 ${p95} ms; ${about}; brightness day ${dayFar}, night ${nightFar}, fire ${nightFire}`,
    });
    expect(p95, `p95 frame time ${p95} ms; ${about}`).toBeLessThan(16);
  } finally {
    admin('lighting:time', '12:00');
    admin('weather:set', 'clear', 'starter:town');
  }
  expect(errors).toEqual([]);
});
