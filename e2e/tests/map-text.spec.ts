import { expect, type Page, test } from '@playwright/test';
import { PNG } from 'pngjs';
import { type OwnGame, ownGame } from '../scripts/own-game.ts';

/**
 * Names on the map. Their size and place are measured in screenshots of the
 * canvas: the font is the machine's own, so a stored picture would only fit
 * the machine that made it.
 */
const TILE = 32;
const app = (page: Page) => page.locator('#app');

type Colour = (r: number, g: number, b: number) => boolean;
/** The player's own name. */
const own: Colour = (r, g, b) => r > 240 && g > 210 && b > 90 && b < 160;
/** The names of the pile and of eve, coloured by a module (e2e/scripts/editor-game.ts): the placeholder tiles have white letters. */
const magenta: Colour = (r, g, b) => r > 200 && g < 110 && b > 200;

async function enter(page: Page, game: OwnGame, size: number, name = 'ada'): Promise<void> {
  // 12 tiles a side fit a square view, so its size picks the zoom.
  await page.setViewportSize({ width: size, height: size });
  await page.goto(`${game.url()}/?name=${name}`);
  await expect(app(page)).toHaveAttribute('data-state', 'playing', { timeout: 30_000 });
  // Midday without rain: nothing tints the text.
  game.cli('admin', 'lighting:time', '12:00');
  game.cli('admin', 'weather:set', 'clear');
  // The rain takes seconds to fade out and darkens the text meanwhile: wait for the name's full colour.
  // Eve's page has another one, and ada's comes after it.
  if (name !== 'ada') return;
  const full: Colour = (r, g, b) => r >= 254 && Math.abs(g - 230) <= 1 && Math.abs(b - 128) <= 1;
  const middle = { x: -60, y: -size / 2, w: 120, h: size / 2 };
  await expect.poll(async () => (await lines(page, full, middle)).length, { timeout: 30_000 }).toBeGreaterThan(0);
}

/** The rows of text in a colour, as [top, bottom] in pixels, inside a box around the view's centre. */
async function lines(page: Page, colour: Colour, box: { x: number; y: number; w: number; h: number }) {
  // Only the map: windows and the chat are DOM.
  const shot = PNG.sync.read(
    await page.locator('#app canvas').first().screenshot({ style: '#app > :not(canvas) { visibility: hidden }' }),
  );
  const out: [number, number][] = [];
  const left = Math.round(shot.width / 2 + box.x);
  const top = Math.round(shot.height / 2 + box.y);
  for (let y = Math.max(0, top); y < Math.min(shot.height, top + box.h); y++) {
    let hit = false;
    for (let x = Math.max(0, left); x < Math.min(shot.width, left + box.w) && !hit; x++) {
      const i = (y * shot.width + x) * 4;
      hit = colour(shot.data[i] ?? 0, shot.data[i + 1] ?? 0, shot.data[i + 2] ?? 0);
    }
    const last = out.at(-1);
    if (!hit) continue;
    // An "i" or a faint row leaves a gap of one inside a line.
    if (last !== undefined && last[1] >= y - 2) last[1] = y;
    else out.push([y, y]);
  }
  return out;
}

const ownNameHeight = async (page: Page, zoom: number): Promise<number> => {
  const box = { x: -60, y: -2.5 * TILE * zoom, w: 120, h: 2.5 * TILE * zoom };
  await expect.poll(async () => (await lines(page, own, box)).length).toBeGreaterThan(0);
  const rows = await lines(page, own, box);
  return (rows.at(-1)?.[1] ?? 0) - (rows[0]?.[0] ?? 0) + 1;
};

test.describe('by default', () => {
  const game = ownGame('map-text', 5130, '--pile');

  test('names keep their size at every zoom', async ({ page }) => {
    await enter(page, game, 12 * TILE);
    const small = await ownNameHeight(page, 1);
    await page.setViewportSize({ width: 36 * TILE, height: 36 * TILE });
    await expect.poll(async () => Math.abs((await ownNameHeight(page, 3)) - small)).toBeLessThanOrEqual(1);
    expect(small).toBeGreaterThanOrEqual(5);
    expect(small).toBeLessThanOrEqual(10);
  });

  test('names of items on one tile stack, and the rest are counted', async ({ page }) => {
    await enter(page, game, 24 * TILE);
    // Two tiles above the player, at zoom 2: from the item's tile up over the lines of a pile.
    const box = { x: -60, y: -4.5 * TILE * 2, w: 120, h: 2 * TILE * 2 + 8 };
    await expect.poll(async () => (await lines(page, magenta, box)).length).toBe(5);
    const rows = await lines(page, magenta, box);
    // One line every text size + 4 pixels, give or take the letters' own heights.
    for (let i = 1; i < rows.length; i++) {
      const apart = (rows[i]?.[1] ?? 0) - (rows[i - 1]?.[1] ?? 0);
      expect(apart).toBeGreaterThanOrEqual(12);
      expect(apart).toBeLessThanOrEqual(16);
    }
  });
});

test.describe('with larger text', () => {
  const game = ownGame('map-text-large', 5110, '--map-text={ names: 20, floating: 22 }');

  test('mapText.names sets the size of names', async ({ page }) => {
    await enter(page, game, 24 * TILE);
    const height = await ownNameHeight(page, 2);
    expect(height).toBeGreaterThanOrEqual(13);
    expect(height).toBeLessThanOrEqual(19);
  });
});

test.describe('in the dark', () => {
  // Zoom 1: without a graphics card, fog at night over a larger view draws 3 frames a second on CI.
  const VIEW = 12 * TILE;
  /** What is drawn above a tile, up to two tiles up, with the player at `self`. */
  const above = (tile: { x: number; y: number }, self: { x: number; y: number }) => ({
    x: (tile.x - self.x) * TILE - 40,
    y: (tile.y - self.y - 1.5) * TILE,
    w: 80,
    h: 1.5 * TILE,
  });
  const night = (game: OwnGame) => {
    game.cli('admin', 'lighting:time', '00:00');
    game.cli('admin', 'weather:set', 'starter:fog');
  };
  /** Moves a player and waits until the page shows it there. */
  const put = async (game: OwnGame, page: Page, name: string, x: number, y: number, floor = 0) => {
    game.cli('admin', 'teleport', name, String(x), String(y), String(floor));
    await expect(app(page)).toHaveAttribute('data-self', `${x},${y}`);
    await expect(app(page)).toHaveAttribute('data-floor', String(floor));
  };
  // Side by side in the arena, where players can target each other, away from the lamps.
  const ADA = { x: 19, y: 4 };
  const EVE = { x: 20, y: 4 };

  for (const aboveDark of ['none', 'own', 'all'] as const)
    test.describe(`aboveDark: ${aboveDark}`, () => {
      const game = ownGame(
        `above-dark-${aboveDark}`,
        { none: 5090, own: 5070, all: 5050 }[aboveDark],
        `--map-text={ aboveDark: '${aboveDark}' }`,
        '--paint-eve',
        '--without-rats',
      );

      test('names keep their colour as far as the game asked', async ({ page, browser }) => {
        const other = await browser.newPage();
        await enter(other, game, VIEW, 'eve');
        await enter(page, game, VIEW);
        await put(game, page, 'ada', ADA.x, ADA.y);
        await put(game, other, 'eve', EVE.x, EVE.y);
        const mine = async () => (await lines(page, own, above(ADA, ADA))).length > 0;
        const hers = async () => (await lines(page, magenta, above(EVE, ADA))).length > 0;
        await expect.poll(async () => [await mine(), await hers()]).toEqual([true, true]);
        night(game);
        await expect
          .poll(async () => [await mine(), await hers()], { timeout: 30_000 })
          .toEqual([aboveDark !== 'none', aboveDark === 'all']);
        // A target's name is lifted with `own`.
        // In a view this small the HUD lies over her.
        await page.addStyleTag({ content: '#app > :not(canvas) { visibility: hidden }' });
        await page.mouse.click(VIEW / 2 + (EVE.x - ADA.x) * TILE, VIEW / 2);
        await expect(page.locator('[data-panel="combat:target"]')).toContainText('eve');
        await expect.poll(hers).toBe(aboveDark !== 'none');

        if (aboveDark === 'all') {
          // Under the roof of the house she can't be seen from outside, on the floor above only while it is drawn.
          await put(game, page, 'ada', 6, 9);
          await put(game, other, 'eve', 6, 5);
          const inside = async () => (await lines(page, magenta, above({ x: 6, y: 5 }, { x: 6, y: 9 }))).length > 0;
          await expect(app(page)).toHaveAttribute('data-roof', 'shown');
          await expect.poll(inside).toBe(false);
          await put(game, page, 'ada', 6, 6);
          await expect(app(page)).toHaveAttribute('data-roof', 'hidden');
          const near = async () => (await lines(page, magenta, above({ x: 6, y: 5 }, { x: 6, y: 6 }))).length > 0;
          await expect.poll(near).toBe(true);
          await put(game, other, 'eve', 6, 5, 1);
          await expect.poll(near).toBe(false);
        }
        await other.close();
      });
    });
});
