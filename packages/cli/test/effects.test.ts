import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { asciiGame, writeGameFolder } from '@flagstone-engine/testkit';
import { PNG } from 'pngjs';
import { beforeAll, describe, expect, it } from 'vitest';
import { runCli } from '../src/index.ts';

/**
 * Golden images of every effect (M9, decision 0047), drawn by
 * `map render --effects`: the game runs, the client parts of the effect
 * modules run headless, and the effects are rasterized over the map.
 * After an intended visual change: `UPDATE_GOLDEN=1 pnpm test`, look at
 * the PNGs, commit them.
 */
const here = fileURLToPath(new URL('.', import.meta.url));
const updateGolden = process.env.UPDATE_GOLDEN === '1';
// Inside the repository, so the config's imports find the workspace modules.
const dir = join(here, '.tmp', 'effects-game');

const ROOM = [
  '################',
  '#..............#',
  '#......=.......#',
  '#..............#',
  '#..............#',
  '#..........~~..#',
  '#..............#',
  '################',
];

beforeAll(() => {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const spec = asciiGame(ROOM, {
    files: {
      'content/tilesets/tiles.tileset.json': {
        image: 'tiles.png',
        columns: 2,
        count: 4,
        tiles: {
          '1': { blocksMove: true, blocksSight: true },
          '2': { moveCost: 2 },
          '3': { blocksMove: true, properties: { light: { radius: 3, color: '#ff9944' }, particles: 'test:smoke' } },
        },
      },
      'content/particles/smoke.json': {
        rate: 12,
        lifetimeMs: 1500,
        speed: 1.2,
        spread: 40,
        size: [0.2, 0.5],
        colors: ['#888888', '#cccccc'],
        alpha: [0.8, 0],
        soft: true,
      },
      'content/particles/fire.json': {
        rate: 30,
        lifetimeMs: 600,
        speed: 1,
        spread: 50,
        size: [0.3, 0.05],
        colors: ['#ffee66', '#ff5511'],
        blend: 'add',
      },
      'content/weather/rain.json': { name: 'Rain', precipitation: { kind: 'rain', density: 6 }, ambient: '#9098a8' },
      'content/weather/snow.json': {
        name: 'Snow',
        precipitation: { kind: 'snow', density: 5, speed: 2, size: 0.25, color: '#ffffff' },
      },
      'content/weather/fog.json': { name: 'Fog', fog: { alpha: 0.4 } },
    },
    entities: [
      { id: 'lamp', type: 'light', x: 3, y: 3, props: { radius: 4, color: '#fff0c0' } },
      { id: 'blue', type: 'light', x: 12, y: 2, props: { radius: 3, color: '#6688ff', intensity: 0.8 } },
      { id: 'fire', type: 'emitter', x: 12, y: 5, props: { particles: 'test:fire' } },
    ],
    maps: { cave: { rows: ROOM, properties: { lighting: { ambient: '#141018' } } } },
  });
  writeGameFolder(spec, dir);
  const config = JSON.stringify({ ...spec.config, server: { lingerMs: 0 } }, null, 2);
  writeFileSync(
    join(dir, 'flagstone.config.ts'),
    `import { lighting } from '@flagstone-engine/lighting';
import { particles } from '@flagstone-engine/particles';
import { weather } from '@flagstone-engine/weather';

export default {
  ...${config},
  modules: [[lighting, { startTime: '12:00' }], [particles, {}], [weather, { fadeMs: 0 }]],
};
`,
  );
});

async function render(name: string, ...args: string[]): Promise<PNG> {
  const out = join(dir, `${name}.png`);
  const err: string[] = [];
  const result = await runCli(
    ['map', 'render', args[0] ?? 'map', '--out', out, '--scale', '2', '--no-entities', '--dir', dir, ...args.slice(1)],
    {
      out: () => {},
      err: (t) => err.push(t),
    },
  );
  expect(err.join(''), 'render failed').toBe('');
  expect(result.code).toBe(0);
  const actual = PNG.sync.read(readFileSync(out));
  const golden = join(here, 'golden', `effects-${name}.png`);
  if (updateGolden || !existsSync(golden)) {
    if (!updateGolden) throw new Error('Golden image missing. Run UPDATE_GOLDEN=1 pnpm test to create it.');
    mkdirSync(join(here, 'golden'), { recursive: true });
    writeFileSync(golden, readFileSync(out));
    return actual;
  }
  const expected = PNG.sync.read(readFileSync(golden));
  expect([actual.width, actual.height]).toEqual([expected.width, expected.height]);
  let differing = 0;
  for (let i = 0; i < actual.data.length; i++) if (actual.data[i] !== expected.data[i]) differing++;
  expect(differing, `pixels differ from golden/effects-${name}.png`).toBe(0);
  return actual;
}

const brightness = (png: PNG, x: number, y: number): number => {
  const i = (y * png.width + x) * 4;
  return (png.data[i] ?? 0) + (png.data[i + 1] ?? 0) + (png.data[i + 2] ?? 0);
};

describe('golden images of effects (map render --effects)', () => {
  it('lighting: night with placed and tile lights', async () => {
    const night = await render('lighting-night', 'map', '--effects', 'lighting', '--time', '23:00');
    const plain = await render('plain', 'map');
    // Dark away from lights, bright at the lamp (tile 3,3 at scale 2 and 16 px tiles).
    expect(brightness(night, 9 * 32 + 16, 6 * 32 + 16)).toBeLessThan(brightness(plain, 9 * 32 + 16, 6 * 32 + 16) / 2);
    expect(brightness(night, 3 * 32 + 16, 3 * 32 + 16)).toBeGreaterThan(
      brightness(plain, 3 * 32 + 16, 3 * 32 + 16) * 0.8,
    );
  }, 30_000);

  it('lighting: dusk', async () => {
    await render('lighting-dusk', 'map', '--effects', 'lighting', '--time', '19:30');
  }, 30_000);

  it('lighting: a cave with a fixed ambient', async () => {
    await render('lighting-cave', 'cave', '--effects', 'lighting');
  }, 30_000);

  it('particles: a placed emitter and a tile emitter', async () => {
    await render('particles', 'map', '--effects', 'particles', '--ms', '3000');
  }, 30_000);

  it('weather: rain, snow and fog', async () => {
    await render('weather-rain', 'map', '--effects', 'weather', '--weather', 'test:rain');
    await render('weather-snow', 'map', '--effects', 'weather', '--weather', 'test:snow');
    await render('weather-fog', 'map', '--effects', 'weather', '--weather', 'test:fog');
  }, 60_000);

  it('everything at once: a rainy night with fire and smoke', async () => {
    await render('all', 'map', '--effects', 'all', '--time', '22:00', '--weather', 'test:rain');
  }, 30_000);
});

describe('map render --effects in a game with chat and scripts (#78)', () => {
  // An NPC whose onThink script writes a chat line to everyone: the render
  // needs the game's scripts, and the headless chat client gets a line.
  const game = join(here, '.tmp', 'effects-chat-game');
  beforeAll(() => {
    rmSync(game, { recursive: true, force: true });
    mkdirSync(join(game, 'scripts'), { recursive: true });
    const spec = asciiGame(ROOM, {
      files: {
        'content/sprites/rat.sprite.json': {
          image: 'hero.png',
          frameWidth: 16,
          frameHeight: 16,
          animations: { idle: { frames: [0], ms: 100 } },
        },
        'content/npcs/rat.json': { name: 'Rat', sprite: 'test:rat', onThink: 'test:think' },
      },
      entities: [{ id: 'rats', type: 'npc_spawner', x: 8, y: 4, props: { npc: 'test:rat' } }],
    });
    writeGameFolder(spec, game);
    writeFileSync(
      join(game, 'scripts', 'think.ts'),
      `import type {} from '@flagstone-engine/chat/shared';
import { defineScript } from '@flagstone-engine/sim';

export const think = defineScript('test:think', (ctx) => {
  if (ctx.has('chat')) ctx.use('chat').system('The rat squeaks.', 'all');
});
`,
    );
    const config = JSON.stringify({ ...spec.config, server: { lingerMs: 0 } }, null, 2);
    writeFileSync(
      join(game, 'flagstone.config.ts'),
      `import { chat } from '@flagstone-engine/chat';
import { lighting } from '@flagstone-engine/lighting';
import { npc } from '@flagstone-engine/npc';

export default {
  ...${config},
  modules: [[chat, {}], [lighting, { startTime: '22:00' }], [npc, { thinkMs: 100 }]],
};
`,
    );
  });

  it('draws the effects', async () => {
    const out = join(game, 'all.png');
    const err: string[] = [];
    const lines: string[] = [];
    const result = await runCli(['map', 'render', 'map', '--out', out, '--effects', 'all', '--json', '--dir', game], {
      out: (t) => lines.push(t),
      err: (t) => err.push(t),
    });
    expect({ code: result.code, output: err.join('') + lines.join('') }).toMatchObject({ code: 0 });
    expect(JSON.parse(lines.join(''))).toMatchObject({ effects: expect.arrayContaining(['chat', 'lighting']) });
  }, 30_000);
});
