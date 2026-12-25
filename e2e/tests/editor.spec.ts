import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type Browser, expect, type Page, test } from '@playwright/test';

/**
 * M7 and M8 acceptance (docs/08-roadmap.md): the editor at /editor/ on a
 * copy of the starter (e2e/scripts/editor-game.ts), so the files it writes
 * are thrown away. One serial file: editors on the same server hear each
 * other's edits in their status line, so these tests must not run at the
 * same time.
 */
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const game = join(root, 'e2e/.tmp/editor-game');
const bin = join(root, 'packages/cli/dist/bin.js');
const BASE = 'http://127.0.0.1:5198';
const CHUNK = 'content/maps/town/chunks/0/0_0.json';
/** Global tile ID of water (placeholder tile 5) on the starter's maps. */
const WATER = 6;
const GRASS = 1;
/** Water's index in the placeholder tileset (blocks movement). */
const WATER_INDEX = 5;

test.use({ baseURL: BASE });
test.describe.configure({ mode: 'serial' });

const readJson = <T>(rel: string): T => JSON.parse(readFileSync(join(game, rel), 'utf8')) as T;
const groundAt = (x: number, y: number): number =>
  readJson<{ layers: { ground: number[][] } }>(CHUNK).layers.ground[y]?.[x] ?? -1;

function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  return errors;
}

/** A grass cell of the town away from the edges and every placed entity. */
function freeGrass(skip: readonly { x: number; y: number }[] = []): { x: number; y: number } {
  const entities = readJson<{ x: number; y: number }[]>('content/maps/town/entities.json');
  const taken = (x: number, y: number) =>
    [...entities, ...skip].some((e) => Math.abs(e.x - x) <= 2 && Math.abs(e.y - y) <= 2);
  for (let y = 10; y < 28; y++)
    for (let x = 4; x < 28; x++) if (groundAt(x, y) === GRASS && !taken(x, y)) return { x, y };
  throw new Error('no free grass');
}

async function openEditor(page: Page): Promise<void> {
  await page.goto('/editor/');
  await expect(page.locator('#app')).toHaveAttribute('data-ready', 'true', { timeout: 20_000 });
  await expect(page.locator('[data-editor-view]')).toHaveAttribute('data-map', 'starter:town');
}

/** Moves the mouse over a map cell, correcting by the cursor the editor reports. */
async function hoverCell(page: Page, cell: { x: number; y: number }): Promise<{ x: number; y: number }> {
  const view = page.locator('[data-editor-view]');
  const box = await view.boundingBox();
  if (box === null) throw new Error('no map view');
  const zoom = Number((await view.getAttribute('data-zoom')) ?? '1');
  const size = 32 * zoom;
  let px = box.x + box.width / 2;
  let py = box.y + box.height / 2;
  for (let i = 0; i < 4; i++) {
    await page.mouse.move(px, py);
    const [cx = 0, cy = 0] = ((await view.getAttribute('data-cursor')) ?? '0,0').split(',').map(Number);
    if (cx === cell.x && cy === cell.y) return { x: px, y: py };
    px += (cell.x - cx) * size;
    py += (cell.y - cy) * size;
  }
  throw new Error(`could not point at ${cell.x},${cell.y}`);
}

/** Picks a tile of the placeholder tileset in the tiles panel (the sheet is drawn at 2x). */
async function pickTile(page: Page, index: number): Promise<void> {
  const sheet = page.locator('[data-sheet="starter:placeholder"]');
  const scale = ((await sheet.boundingBox())?.width ?? 256) / 128;
  await sheet.click({
    position: { x: ((index % 4) + 0.5) * 32 * scale, y: (Math.floor(index / 4) + 0.5) * 32 * scale },
  });
}

const status = (page: Page) => page.locator('[data-status]');

test('paint tiles and see the files change; undo restores them', async ({ page }) => {
  const errors = collectErrors(page);
  await openEditor(page);
  const cell = freeGrass();
  await pickTile(page, 5);
  await page.locator('[data-tool="brush"]').click();
  const at = await hoverCell(page, cell);
  await page.mouse.click(at.x, at.y);
  await expect(status(page)).toContainText(`Brush: ${CHUNK}`);
  expect(groundAt(cell.x, cell.y)).toBe(WATER);

  await page.locator('[data-action="undo"]').click();
  await expect(status(page)).toContainText(`Undone: ${CHUNK}`);
  expect(groundAt(cell.x, cell.y)).toBe(GRASS);
  await page.keyboard.press('Control+Shift+Z');
  await expect(status(page)).toContainText(`Redone: ${CHUNK}`);
  expect(groundAt(cell.x, cell.y)).toBe(WATER);
  await page.keyboard.press('Control+Z');
  await expect(status(page)).toContainText('Undone');
  expect(groundAt(cell.x, cell.y)).toBe(GRASS);

  // A rectangle and the collision overlay: water blocks movement.
  await page.locator('[data-tool="rect"]').click();
  await hoverCell(page, cell);
  await page.mouse.down();
  const b = await hoverCell(page, { x: cell.x + 1, y: cell.y + 1 });
  await page.mouse.move(b.x, b.y);
  await page.mouse.up();
  await expect(status(page)).toContainText('Rectangle');
  expect([groundAt(cell.x, cell.y), groundAt(cell.x + 1, cell.y + 1)]).toEqual([WATER, WATER]);
  const view = page.locator('[data-editor-view]');
  await page.locator('[data-control="overlay"]').selectOption('collision');
  const before = Number(((await view.getAttribute('data-overlay')) ?? ':0').split(':')[1]);
  await page.keyboard.press('Control+Z');
  await expect(status(page)).toContainText('Undone');
  await expect
    .poll(async () => Number(((await view.getAttribute('data-overlay')) ?? ':0').split(':')[1]))
    .toBe(before - 4);
  expect(errors).toEqual([]);
});

test('place a spawner and see its NPCs in the dev world ("Play here")', async ({ page, context }) => {
  const errors = collectErrors(page);
  await openEditor(page);
  const cell = freeGrass([{ x: 0, y: 0 }]);
  await page.locator('[data-panel-tab="entities"]').click();
  await page.locator('[data-control="entity-type"]').selectOption('npc_spawner');
  await page.keyboard.press('n');
  const at = await hoverCell(page, cell);
  await page.mouse.click(at.x, at.y);
  await expect(status(page)).toContainText('Place npc_spawner: content/maps/town/entities.json');
  const form = page.locator('[data-entity-form]');
  await form.locator('[data-field="/props/npc"]').selectOption('starter:lurker');
  await form.locator('[data-action="save-entity"]').click();
  await expect(status(page)).toContainText('Edit spawner');
  const placed = readJson<{ id: string; type: string; x: number; y: number; props: { npc: string } }[]>(
    'content/maps/town/entities.json',
  ).find((e) => e.id === 'spawner');
  expect(placed).toMatchObject({ type: 'npc_spawner', x: cell.x, y: cell.y, props: { npc: 'starter:lurker' } });

  // The dev world is rebuilt with the spawner; play next to it.
  await page.waitForTimeout(1_500);
  const next = await hoverCell(page, { x: cell.x, y: cell.y + 2 });
  await page.mouse.move(next.x, next.y);
  const [game] = await Promise.all([context.waitForEvent('page'), page.locator('[data-action="play"]').click()]);
  await expect(game.locator('#app')).toHaveAttribute('data-state', 'playing', { timeout: 20_000 });
  await expect
    .poll(async () => (await game.locator('#app').getAttribute('data-names')) ?? '', { timeout: 20_000 })
    .toContain('Cave Lurker');
  await game.close();
  expect(errors).toEqual([]);
});

test('create an item through the generated form and find it valid', async ({ page }) => {
  const errors = collectErrors(page);
  await openEditor(page);
  await page.locator('[data-panel-tab="content"]').click();
  await page.locator('[data-control="content-type"]').selectOption('items');
  await page.locator('[data-control="content-name"]').fill('oak_wand');
  await page.locator('[data-action="new-content"]').click();
  const form = page.locator('[data-content-form="starter:oak_wand"]');
  await expect(form).toBeVisible();
  await form.locator('[data-field="/name"]').fill('Oak Wand');
  await form.locator('[data-toggle="/sprite"]').check();
  await form.locator('[data-field="/sprite"]').selectOption('starter:items');
  await form.locator('[data-toggle="/value"]').check();
  await form.locator('[data-field="/value"]').fill('12');
  await form.locator('[data-action="save-content"]').click();
  await expect(status(page)).toContainText('Edit starter:oak_wand: content/items/oak_wand.json');
  expect(readJson('content/items/oak_wand.json')).toEqual({ name: 'Oak Wand', sprite: 'starter:items', value: 12 });

  const validate = JSON.parse(
    execFileSync(process.execPath, [bin, 'validate', game, '--json'], { encoding: 'utf8' }),
  ) as {
    ok: boolean;
  };
  expect(validate.ok).toBe(true);
  const shown = JSON.parse(
    execFileSync(process.execPath, [bin, 'content', 'show', 'items', 'oak_wand', '--dir', game, '--json'], {
      encoding: 'utf8',
    }),
  ) as { value: { name: string; value: number } };
  expect(shown.value).toMatchObject({ name: 'Oak Wand', value: 12 });

  // An invalid reference is refused with validate's code, and nothing is written.
  await form.locator('[data-action="json-mode"]').click();
  await form.locator('[data-field="json"]').fill('{ "name": "Oak Wand", "sprite": "starter:nope" }');
  await form.locator('[data-action="save-content"]').click();
  await expect(status(page)).toContainText('TW1212');
  expect(readJson('content/items/oak_wand.json')).toMatchObject({ sprite: 'starter:items' });
  expect(errors).toEqual([]);
});

test('editing a file on disk while the editor is open updates the editor', async ({ page }) => {
  const errors = collectErrors(page);
  await openEditor(page);
  await page.locator('[data-panel-tab="content"]').click();
  await page.locator('[data-control="content-type"]').selectOption('npcs');
  await page.locator('[data-content="starter:rat"]').click();
  const form = page.locator('[data-content-form="starter:rat"]');
  await expect(form.locator('[data-field="/name"]')).toHaveValue('Rat');

  const file = join(game, 'content/npcs/rat.json');
  writeFileSync(file, readFileSync(file, 'utf8').replace('"Rat"', '"Sewer Rat"'));
  await expect(form.locator('[data-field="/name"]')).toHaveValue('Sewer Rat', { timeout: 10_000 });
  await expect(status(page)).toContainText('Changed on disk: content/npcs/rat.json');

  // A tile changed on disk shows on the map (the editor's copy of the chunk follows the file).
  const cell = freeGrass([{ x: 0, y: 0 }]);
  const chunk = readJson<{ layers: { ground: number[][] } }>(CHUNK);
  const row = chunk.layers.ground[cell.y];
  if (row === undefined) throw new Error('no row');
  row[cell.x] = WATER;
  writeFileSync(join(game, CHUNK), JSON.stringify(chunk));
  await expect(status(page)).toContainText(`Changed on disk: ${CHUNK}`, { timeout: 10_000 });
  await page.locator('[data-control="overlay"]').selectOption('collision');
  const view = page.locator('[data-editor-view]');
  const blocked = async () => Number(((await view.getAttribute('data-overlay')) ?? ':0').split(':')[1]);
  const start = await blocked();
  row[cell.x] = GRASS;
  writeFileSync(join(game, CHUNK), JSON.stringify(chunk));
  await expect.poll(blocked, { timeout: 10_000 }).toBe(start - 1);
  expect(errors).toEqual([]);
});

// M8: live editing.
async function editorTab(browser: Browser, name: string): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await page.goto(`/editor/?name=${name}`);
  await expect(page.locator('#app')).toHaveAttribute('data-ready', 'true', { timeout: 20_000 });
  await expect(page.locator('[data-editor-view]')).toHaveAttribute('data-map', 'starter:town');
  return page;
}

const blocked = async (page: Page): Promise<number> =>
  Number(((await page.locator('[data-editor-view]').getAttribute('data-overlay')) ?? ':0').split(':')[1]);

test('two editors and a player: a painted wall reaches everyone and moves the player', async ({ browser }) => {
  // Three pages (two editors and a player) take about 30 s to open on a busy CI runner.
  test.setTimeout(90_000);
  const ann = await editorTab(browser, 'ann');
  const ben = await editorTab(browser, 'ben');
  // Each editor lists the other.
  await expect(ann.locator('[data-editors]')).toHaveAttribute('data-editors', /ben/);
  await expect(ben.locator('[data-editors]')).toHaveAttribute('data-editors', /ann/);

  const player = await (await browser.newContext()).newPage();
  await player.goto('/?name=wanda');
  const app = player.locator('#app');
  await expect(app).toHaveAttribute('data-state', 'playing', { timeout: 20_000 });
  // Step off the start tile (painting it over would be refused: TW1027).
  const start = (await app.getAttribute('data-self')) ?? '';
  await player
    .locator('canvas')
    .click({ position: { x: 5, y: 5 }, trial: true })
    .catch(() => undefined);
  await player.keyboard.press('ArrowDown');
  await expect.poll(async () => (await app.getAttribute('data-self')) ?? '', { timeout: 10_000 }).not.toBe(start);
  await player.waitForTimeout(500);
  const [px = 0, py = 0] = ((await app.getAttribute('data-self')) ?? '').split(',').map(Number);
  const original = groundAt(px, py);
  expect(original).not.toBe(WATER);

  await ben.locator('[data-control="overlay"]').selectOption('collision');
  const before = await blocked(ben);
  // Ann's cursor shows on Ben's map.
  await hoverCell(ann, { x: px, y: py });
  await expect(ben.locator('[data-editor-view]')).toHaveAttribute('data-presence', /presence:/);

  const sheet = ann.locator('[data-sheet="starter:placeholder"]');
  const scale = ((await sheet.boundingBox())?.width ?? 256) / 128;
  await sheet.click({
    position: { x: ((WATER_INDEX % 4) + 0.5) * 32 * scale, y: (Math.floor(WATER_INDEX / 4) + 0.5) * 32 * scale },
  });
  await ann.locator('[data-tool="brush"]').click();
  const at = await hoverCell(ann, { x: px, y: py });
  await ann.mouse.click(at.x, at.y);
  await expect(ann.locator('[data-status]')).toContainText(`Brush: ${CHUNK}`);
  expect(groundAt(px, py)).toBe(WATER);

  // Ben sees the new water; the player no longer stands on it.
  await expect.poll(() => blocked(ben), { timeout: 10_000 }).toBe(before + 1);
  await expect(ben.locator('[data-status]')).toContainText('ann:');
  await expect
    .poll(async () => (await app.getAttribute('data-self')) ?? '', { timeout: 10_000 })
    .not.toBe(`${px},${py}`);

  // Put the tile back for the other tests.
  await ann.locator('[data-action="undo"]').click();
  await expect(ann.locator('[data-status]')).toContainText('Undone');
  expect(groundAt(px, py)).toBe(original);

  // The admin panel lists the player and kicks them.
  await ben.locator('[data-panel-tab="admin"]').click();
  const row = ben.locator('[data-player="wanda"]');
  await expect(row).toBeVisible({ timeout: 10_000 });
  await row.locator('[data-action="kick"]').click();
  await expect(app).toHaveAttribute('data-state', 'closed', { timeout: 10_000 });
  await ben.locator('[data-admin-view="audit"]').click();
  await expect(ben.locator('[data-log="audit"]')).toContainText('kick wanda');
  // Pages left open keep rendering and slow this worker's next tests.
  for (const page of [ann, ben, player]) await page.context().close();
});
