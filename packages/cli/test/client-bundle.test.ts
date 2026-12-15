import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { connectBot } from '@flagstone-engine/bots';
import { afterAll, describe, expect, it } from 'vitest';
import { DEFAULT_CLIENT_DIR } from '../src/dev.ts';

const here = dirname(fileURLToPath(import.meta.url));
const starter = join(here, '../../../examples/starter');
// Inside the package so the game's imports of @flagstone-engine/* resolve through cli's node_modules.
// Own folder: test files run in parallel and afterAll removes only this one (#63).
const tmp = join(here, '.tmp', 'client-bundle');
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

function io() {
  const out: string[] = [];
  const err: string[] = [];
  return { io: { out: (t: string) => out.push(t), err: (t: string) => err.push(t) }, out, err };
}

/** The starter with a game-local module whose parts are chosen by the `browser` condition of package `imports`. */
function gameWithModule(): string {
  mkdirSync(tmp, { recursive: true });
  const dir = join(mkdtempSync(join(tmp, 'game-')), 'starter');
  cpSync(starter, dir, {
    recursive: true,
    filter: (src) => !src.startsWith(join(starter, 'data')) && !src.startsWith(join(starter, 'node_modules')),
  });
  const mod = join(dir, 'modules', 'hello');
  mkdirSync(mod, { recursive: true });
  writeFileSync(
    join(mod, 'shared.ts'),
    "import { defineModule } from '@flagstone-engine/sim';\nexport const helloModule = defineModule({ id: 'hello', version: '1.2.3' });\n",
  );
  writeFileSync(
    join(mod, 'server.ts'),
    "import { defineServer } from '@flagstone-engine/server';\nimport { helloModule } from './shared.ts';\nexport const hello = defineServer(helloModule, (ctx) => { ctx.log('SERVER_PART'); return {}; });\n",
  );
  writeFileSync(
    join(mod, 'client.ts'),
    [
      "import { defineClient } from '@flagstone-engine/client';",
      "import { helloModule } from './shared.ts';",
      'export const hello = defineClient(helloModule, (ctx) => {',
      "  ctx.panel({ id: 'hello', title: 'Hello', hud: true, mount: (el) => { el.textContent = 'CLIENT_PART'; return undefined; } });",
      '  return {};',
      '});',
      '',
    ].join('\n'),
  );
  writeFileSync(
    join(dir, 'package.json'),
    JSON.stringify({
      name: 'starter-copy',
      private: true,
      type: 'module',
      imports: { '#hello': { browser: './modules/hello/client.ts', default: './modules/hello/server.ts' } },
    }),
  );
  // The starter's settings with only the game-local module: its optional
  // modules are not reachable from here, and the starter boots without them.
  const configPath = join(dir, 'flagstone.config.ts');
  const config = [
    "import { defineGame } from '@flagstone-engine/schema';",
    "import { hello } from '#hello';",
    'export default defineGame({',
    "  id: 'starter',",
    "  name: 'Flagstone Starter',",
    "  version: '0.1.0',",
    '  tileSize: 32,',
    "  startMap: 'starter:town',",
    '  startPosition: { x: 12, y: 9 },',
    "  player: { sprite: 'starter:character', speedMs: 200 },",
    '  modules: [[hello, {}]],',
    '});',
    '',
  ].join('\n');
  writeFileSync(configPath, config);
  return dir;
}

describe('per-game browser client', () => {
  it('bundles the client parts of the config modules, caches the build and serves it', async () => {
    const dir = gameWithModule();
    const { dev } = await import('../src/dev.ts');
    const first = io();
    const host = await dev({ dir, port: 0, host: '127.0.0.1', seed: 1, json: false, db: ':memory:' }, first.io);
    if (typeof host === 'number') throw new Error(first.err.join(''));
    try {
      expect(first.err.join('')).toContain('Building the browser client with modules: hello');
      expect(first.err.join('')).toContain('[hello] SERVER_PART');
      const assets = readdirSync(join(dir, 'data', 'client', 'assets')).filter((f) => f.endsWith('.js'));
      const js = assets.map((f) => readFileSync(join(dir, 'data', 'client', 'assets', f), 'utf8')).join('\n');
      expect(js).toContain('CLIENT_PART');
      expect(js).not.toContain('SERVER_PART');
      const page = await fetch(`${host.url}/`);
      expect(await page.text()).toContain('/assets/');
      const bot = await connectBot(host.url, { name: 'alice' });
      expect(bot.welcome?.modules).toEqual([{ id: 'hello', version: '1.2.3' }]);
      bot.close();
    } finally {
      await host.close();
    }
    const second = io();
    const again = await dev({ dir, port: 0, host: '127.0.0.1', seed: 1, json: false, db: ':memory:' }, second.io);
    if (typeof again === 'number') throw new Error(second.err.join(''));
    await again.close();
    expect(second.err.join('')).not.toContain('Building the browser client');
    expect(DEFAULT_CLIENT_DIR).toBeTruthy();
  }, 120_000);
});
