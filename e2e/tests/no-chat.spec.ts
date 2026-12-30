import { type ChildProcess, spawn } from 'node:child_process';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';

/**
 * Without the chat module the party and guild windows show why
 * something was refused, a refusal while the window is closed floats over
 * the player, and nothing mentions `/p`. Runs on its own copy of the
 * starter, with chat left out of the kit.
 */
const root = join(import.meta.dirname, '../..');
const PORT = 5196;
const folder = 'no-chat-game';
const app = (page: Page) => page.locator('#app');
const health = () =>
  fetch(`http://127.0.0.1:${PORT}/health`).then(
    (r) => r.ok,
    () => false,
  );
test.use({ baseURL: `http://127.0.0.1:${PORT}` });

let server: ChildProcess;
test.beforeAll(async () => {
  server = spawn('node', ['e2e/scripts/editor-game.ts', String(PORT), folder, '--without-chat'], {
    cwd: root,
    stdio: 'ignore',
  });
  await expect.poll(health, { timeout: 30_000 }).toBe(true);
});
test.afterAll(() => {
  server.kill('SIGTERM');
});

test('refused party and guild actions say why in a game without chat', async ({ browser }) => {
  const context = await browser.newContext();
  const a = await context.newPage();
  const errors: string[] = [];
  a.on('pageerror', (error) => errors.push(error.message));
  // Floating text is drawn on a canvas, so note every text the page draws.
  await a.addInitScript(() => {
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
  const drew = (text: string) => a.evaluate((t) => (window as unknown as { drawn: Set<string> }).drawn.has(t), text);
  await a.goto('/?name=loner');
  await expect(app(a)).toHaveAttribute('data-state', 'playing', { timeout: 30_000 });
  await expect(a.locator('[data-panel="chat"]')).toHaveCount(0);

  // The party window: a misspelt name.
  const nobody = 'Nobody by that name is online.';
  await a.keyboard.press('KeyP');
  const party = a.locator('[data-panel="parties:window"]');
  await expect(party).toBeVisible();
  await expect(party.getByRole('status')).toBeHidden();
  await party.getByPlaceholder('Character name').fill('nobdy');
  await party.getByRole('button', { name: 'Invite' }).click();
  await expect(party.getByRole('status')).toHaveText(nobody);
  expect(await drew(nobody)).toBe(false);

  // Both invite each other. An invitation that goes out clears the line, and the window has no `/p` hint.
  const b = await context.newPage();
  b.on('pageerror', (error) => errors.push(error.message));
  await b.goto('/?name=friend');
  await expect(app(b)).toHaveAttribute('data-state', 'playing', { timeout: 30_000 });
  await b.keyboard.press('KeyP');
  const theirs = b.locator('[data-panel="parties:window"]');
  await theirs.getByPlaceholder('Character name').fill('loner');
  await theirs.getByRole('button', { name: 'Invite' }).click();
  const invited = a.locator('[data-party-invite]');
  await expect(invited).toHaveCount(1);
  await party.getByPlaceholder('Character name').fill('friend');
  await party.getByRole('button', { name: 'Invite' }).click();
  await expect(party.getByRole('status')).toBeHidden();
  await b.locator('[data-party-invite]').getByRole('button', { name: 'Join' }).click();
  await expect(party).toContainText('Loot: shared.');
  await expect(party).not.toContainText('/p');

  // With the window closed, the refusal floats over the player: loner is in the party by now.
  await a.keyboard.press('KeyP');
  await expect(party).toBeHidden();
  await invited.getByRole('button', { name: 'Join' }).click();
  await expect.poll(() => drew('They are already in a party.'), { timeout: 10_000 }).toBe(true);

  // The guild window: a name that is too short.
  await a.keyboard.press('KeyG');
  const guild = a.locator('[data-panel="guilds:window"]');
  await guild.getByPlaceholder('Guild name').fill('x');
  await guild.getByRole('button', { name: 'Create' }).click();
  await expect(guild.getByRole('status')).toHaveText("Guild names use letters, digits, spaces, ' _ and -.");
  expect(errors).toEqual([]);
  await context.close();
});
