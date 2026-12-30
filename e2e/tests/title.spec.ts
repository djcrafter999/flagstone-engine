import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';

/**
 * The tab and the login page's heading show the game's name, in
 * `flagstone dev` and in `build` + `start`, with modules (the game's own
 * bundle) and without (the prebuilt app). Each game is a folder of its own.
 */
const root = join(import.meta.dirname, '../..');
const starter = join(root, 'examples/starter');
const NAME = 'Salt & <i>Iron</i>';
const flagstone = (...args: string[]) =>
  execFileSync('node', [join(root, 'packages/cli/dist/bin.js'), ...args], { cwd: root, stdio: 'pipe' });

function makeGame(folder: string, modules: boolean): string {
  const dir = join(root, 'e2e/.tmp', folder);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  // The config imports the engine and its modules through the starter's links.
  symlinkSync(realpathSync(join(starter, 'node_modules')), join(dir, 'node_modules'), 'dir');
  if (modules) {
    for (const part of ['content', 'map-scripts', 'scripts', 'package.json'])
      cpSync(join(starter, part), join(dir, part), { recursive: true });
    const config = readFileSync(join(starter, 'flagstone.config.ts'), 'utf8');
    const renamed = config.replace("name: 'Flagstone Starter'", `name: ${JSON.stringify(NAME)}`);
    if (renamed === config) throw new Error("The starter's name changed; update this test.");
    writeFileSync(join(dir, 'flagstone.config.ts'), renamed);
    return dir;
  }
  for (const part of ['content/sprites', 'content/tilesets', 'package.json'])
    cpSync(join(starter, part), join(dir, part), { recursive: true });
  writeFileSync(
    join(dir, 'flagstone.config.ts'),
    `import { defineGame } from '@flagstone-engine/schema';

export default defineGame({
  id: 'starter',
  name: ${JSON.stringify(NAME)},
  tileSize: 32,
  startMap: 'starter:field',
  startPosition: { x: 2, y: 2 },
  player: { sprite: 'starter:character', speedMs: 200 },
});
`,
  );
  flagstone('map', 'new', 'starter:field', '--size', '8x8', '--fill', 'placeholder/0', '--dir', dir);
  return dir;
}

const cases = [
  { command: 'dev', modules: true, port: 5191 },
  { command: 'dev', modules: false, port: 5192 },
  { command: 'start', modules: true, port: 5193 },
  { command: 'start', modules: false, port: 5194 },
] as const;

for (const { command, modules, port } of cases)
  test(`flagstone ${command} shows the game's name, ${modules ? 'with' : 'without'} modules`, async ({ page }) => {
    // Bundling the game's modules takes several seconds.
    test.slow();
    const dir = makeGame(`title-${command}-${modules ? 'modules' : 'plain'}`, modules);
    if (command === 'start') flagstone('build', dir);
    const url = `http://127.0.0.1:${port}`;
    const server: ChildProcess = spawn(
      'node',
      [join(root, 'packages/cli/dist/bin.js'), command, dir, '--port', String(port), '--db', ':memory:'],
      { cwd: root, stdio: 'ignore' },
    );
    try {
      const up = () =>
        fetch(`${url}/health`).then(
          (r) => r.ok,
          () => false,
        );
      await expect.poll(up, { timeout: 60_000 }).toBe(true);
      await page.goto(url);
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(NAME);
      await expect(page).toHaveTitle(NAME);
      if (command === 'dev') {
        await page.goto(`${url}/?name=ann`);
        await expect(page.locator('#app')).toHaveAttribute('data-state', 'playing', { timeout: 30_000 });
        await expect(page).toHaveTitle(NAME);
      }
    } finally {
      server.kill('SIGTERM');
    }
  });
