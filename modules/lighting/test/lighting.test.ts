import { headlessClient } from '@flagstone-engine/client';
import type { EntityId } from '@flagstone-engine/schema';
import { clientContent } from '@flagstone-engine/server';
import { asciiGame, startGame, type TestWorld } from '@flagstone-engine/testkit';
import { describe, expect, it } from 'vitest';
import { lighting as lightingClient } from '../src/client.ts';
import { lighting } from '../src/server.ts';
import { ambientAt, DEFAULT_PALETTE, dayFraction, formatTime, LightSource, offsetFor } from '../src/shared.ts';

const ROOM = ['##########', '#........#', '#........=', '##########'];
const TILES = {
  'content/tilesets/tiles.tileset.json': {
    image: 'tiles.png',
    columns: 2,
    count: 4,
    tiles: {
      '1': { blocksMove: true, blocksSight: true },
      '3': { blocksMove: true, properties: { light: { radius: 2, color: '#ff8800' } } },
    },
  },
};
const LAMP = { id: 'lamp', type: 'light', x: 5, y: 1, props: { radius: 3, color: '#ffffff' } };
// One minute of server time is one game hour.
const CONFIG = { dayLengthMs: 24 * 60_000, startTime: '12:00' };

async function game(properties?: Record<string, unknown>) {
  return startGame(
    asciiGame(ROOM, {
      config: { modules: [[lighting, CONFIG]], server: { lingerMs: 0 } },
      files: TILES,
      entities: [LAMP],
      ...(properties === undefined ? {} : { properties }),
    }),
  );
}

/** A headless client part fed with what a bot received. */
function clientOf(
  world: TestWorld,
  received: readonly Parameters<ReturnType<typeof headlessClient>['receive']>[0][],
  reducedMotion = false,
) {
  const content = clientContent(world.server.project, 0, world.server.modules.contentTypes);
  const client = headlessClient({ content, modules: [[lightingClient, CONFIG]], reducedMotion });
  for (const m of received) client.receive(m);
  return client;
}

const frame = (floor = 0) => ({
  nowMs: 0,
  tileSize: 16,
  zoom: 1,
  originX: 0,
  originY: 0,
  width: 160,
  height: 64,
  bounds: { x0: -1, y0: -1, x1: 11, y1: 5 },
  mapId: 'test:map',
  floor,
  highestFloor: floor,
  underRoof: false,
});

describe('lighting: time of day', () => {
  it('turns server time into a time of day and back', () => {
    const config = { ...CONFIG, palette: [...DEFAULT_PALETTE], defaultMap: 'outdoor' as const };
    expect(formatTime(dayFraction(0, 0, config))).toBe('12:00');
    expect(formatTime(dayFraction(90_000, 0, config))).toBe('13:30');
    expect(formatTime(dayFraction(13 * 60_000, 0, config))).toBe('01:00');
    const offset = offsetFor(21 / 24, 5000, config);
    expect(formatTime(dayFraction(5000, offset, config))).toBe('21:00');
  });

  it('blends the palette between points and wraps past midnight', () => {
    const p = [
      { at: '06:00', ambient: '#000000' },
      { at: '18:00', ambient: '#ffffff' },
    ];
    expect(ambientAt(p, 6 / 24)).toBe(0x000000);
    expect(ambientAt(p, 12 / 24)).toBe(0x808080);
    expect(ambientAt(p, 0)).toBe(0x808080);
    expect(ambientAt(DEFAULT_PALETTE, 12 / 24)).toBe(0xffffff);
  });
});

describe('lighting module', () => {
  it('runs the clock, sets it by command, tells entering players and keeps it across a restart', async () => {
    const world = await game();
    const api = world.server.modules.use('lighting');
    expect(api.time()).toBe('12:00');
    await world.advance({ seconds: 60 });
    expect(api.time()).toBe('13:00');
    expect(world.command('lighting:time 21:30').output).toBe('The time is now 21:30.');
    expect(world.command('lighting:time 25:00').ok).toBe(false);
    const ada = await world.bot('ada');
    expect(ada.events().filter((e) => e.name === 'lighting:time')).toHaveLength(1);
    await world.advance({ seconds: 10 });
    const before = api.time();
    world.restart();
    expect(world.server.modules.use('lighting').time()).toBe(before);
    world.close();
  });

  it('spawns placed lights in the instance and gives entities lights', async () => {
    const world = await game();
    const instance = world.instance();
    const lights = instance?.entities.with(LightSource) ?? [];
    expect(lights.map((id) => instance?.entities.get(id, LightSource)?.radius)).toEqual([3]);
    const ada = await world.bot('ada');
    const api = world.server.modules.use('lighting');
    expect(api.setLight(ada.self().id, { radius: 5 })).toBe(true);
    expect(instance?.entities.get(ada.self().id as EntityId, LightSource)).toEqual({
      radius: 5,
      color: '#ffd9a0',
      intensity: 1,
      flicker: 0,
    });
    expect(api.setLight(ada.self().id, null)).toBe(true);
    expect(instance?.entities.get(ada.self().id as EntityId, LightSource)?.intensity).toBe(0);
    world.close();
  });

  it('draws darkness at night with placed, tile and entity lights; none by day; a fixed ambient where the map says', async () => {
    const world = await game();
    world.command('lighting:time 23:00');
    const ada = await world.bot('ada');
    await world.advance({ ticks: 2 });
    world.server.modules.use('lighting').setLight(ada.self().id, { radius: 2 });
    await world.advance({ ticks: 2 });
    const client = clientOf(world, ada.received);
    client.setClock((world.tick * 1000) / world.server.world.tickRate);
    expect(client.use('lighting').time()).toBe('23:00');
    const fx = client.effects(frame());
    expect(fx.light?.ambient).toBe(ambientAt(DEFAULT_PALETTE, 23 / 24));
    expect(fx.light?.lights.map((l) => [l.x, l.y, l.radius]).sort()).toEqual([
      [1.5, 1.5, 2],
      [5.5, 1.5, 3],
      [9.5, 2.5, 2],
    ]);
    world.command('lighting:time 12:00');
    await world.advance({ ticks: 1 });
    const day = clientOf(world, ada.received);
    day.setClock((world.tick * 1000) / world.server.world.tickRate);
    expect(day.effects(frame()).light).toBeNull();
    world.close();

    const cave = await game({ lighting: { ambient: '#101010' } });
    const bob = await cave.bot('bob');
    await cave.advance({ ticks: 2 });
    expect(clientOf(cave, bob.received).effects(frame()).light?.ambient).toBe(0x101010);
    cave.close();
  });

  it('flickers, but burns steadily with less motion', async () => {
    const world = await game({ lighting: { ambient: '#101010' } });
    const ada = await world.bot('ada');
    world.server.modules.use('lighting').setLight(ada.self().id, { radius: 2, flicker: 0.5 });
    await world.advance({ ticks: 2 });
    const seen = (reducedMotion: boolean) => {
      const client = clientOf(world, ada.received, reducedMotion);
      return new Set(
        [0, 150, 300, 450].map((ms) => {
          client.setClock(100_000 + ms);
          return client.effects(frame()).light?.lights.find((l) => l.x === 1.5)?.intensity;
        }),
      );
    };
    expect(seen(false).size).toBe(4);
    expect(seen(true)).toEqual(new Set([0.75]));
    world.close();
  });

  it('validates the map property and tile property', async () => {
    await expect(
      startGame(asciiGame(ROOM, { config: { modules: [[lighting, {}]] }, properties: { lighting: 'dark' } })),
    ).rejects.toThrow(/TW1076/);
  });
});
