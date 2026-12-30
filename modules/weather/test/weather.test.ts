import { type EffectItem, headlessClient } from '@flagstone-engine/client';
import { clientContent } from '@flagstone-engine/server';
import { asciiGame, startGame, type TestWorld } from '@flagstone-engine/testkit';
import { describe, expect, it } from 'vitest';
import { weather as weatherClient } from '../src/client.ts';
import { weather } from '../src/server.ts';
import { WeatherDefSchema, weatherItems } from '../src/shared.ts';

const ROOM = ['##########', '#........#', '#........#', '##########'];
const FILES = {
  'content/weather/rain.json': { name: 'Rain', precipitation: { kind: 'rain', density: 4 }, ambient: '#a0a0a0' },
  'content/weather/fog.json': { name: 'Fog', fog: {} },
};

async function game(properties: Record<string, unknown>) {
  return startGame(
    asciiGame(ROOM, {
      config: { modules: [[weather, { fadeMs: 1000 }]], server: { lingerMs: 0 } },
      files: FILES,
      properties,
    }),
  );
}

function clientOf(
  world: TestWorld,
  received: readonly Parameters<ReturnType<typeof headlessClient>['receive']>[0][],
  reducedMotion = false,
) {
  const content = clientContent(world.server.project, 0, world.server.modules.contentTypes);
  const client = headlessClient({ content, modules: [[weatherClient, { fadeMs: 1000 }]], reducedMotion });
  for (const m of received) client.receive(m);
  return client;
}

const frame = (nowMs: number, underRoof = false) => ({
  nowMs,
  tileSize: 16,
  zoom: 2,
  originX: 0,
  originY: 0,
  width: 200,
  height: 100,
  bounds: { x0: -1, y0: -1, x1: 8, y1: 5 },
  mapId: 'test:map',
  floor: 0,
  highestFloor: 0,
  underRoof,
});

describe('weather items', () => {
  it('are a pure function of time and view, scaled by the fade', () => {
    const rain = WeatherDefSchema.parse({ name: 'r', precipitation: { kind: 'rain', density: 4 } });
    const view = { width: 200, height: 100, zoom: 1, tileSize: 16, originX: 0, originY: 0 };
    const a: EffectItem[] = [];
    const b: EffectItem[] = [];
    weatherItems(rain, view, 1234, 1, a);
    weatherItems(rain, view, 1234, 1, b);
    expect(a).toEqual(b);
    expect(a).toHaveLength(8);
    const half: EffectItem[] = [];
    weatherItems(rain, view, 1234, 0.5, half);
    expect(half).toHaveLength(4);
  });
});

describe('weather module', () => {
  it('keeps a fixed weather, tells arriving players and draws it outdoors only', async () => {
    const world = await game({ weather: 'test:rain' });
    expect(world.server.modules.use('weather').current('test:map')).toBe('test:rain');
    const ada = await world.bot('ada');
    await world.advance({ ticks: 1 });
    expect(ada.events().find((e) => e.name === 'weather:changed')?.data).toEqual({ id: 'test:rain', instant: true });
    const client = clientOf(world, ada.received);
    expect(client.use('weather').current()).toBe('test:rain');
    const fx = client.effects(frame(0));
    expect(fx.screen.length).toBe(8);
    expect(fx.light?.ambient).toBe(0xa0a0a0);
    // The rain falls, but hangs still with less motion.
    const calm = clientOf(world, ada.received, true);
    const at = (c: typeof client, ms: number) => {
      c.setClock(100_000 + ms);
      return c.effects(frame(0)).screen;
    };
    expect(at(client, 500)).not.toEqual(at(client, 0));
    expect(at(calm, 0)).toHaveLength(8);
    expect(at(calm, 500)).toEqual(at(calm, 0));
    expect(client.effects(frame(0, true)).screen).toHaveLength(0);
    world.close();
  });

  it('picks among kinds on a schedule, fades changes and obeys the admin command', async () => {
    const world = await game({
      weather: {
        kinds: [
          { id: 'clear', weight: 1 },
          { id: 'test:fog', weight: 1 },
        ],
        changeEveryMs: 2000,
      },
    });
    const ada = await world.bot('ada');
    const seen = new Set<string | null>();
    for (let i = 0; i < 20; i++) {
      await world.advance({ ms: 2000 });
      seen.add(world.server.modules.use('weather').current('test:map'));
    }
    expect(seen).toEqual(new Set([null, 'test:fog']));
    expect(world.command('weather:set test:rain').ok).toBe(true);
    expect(world.command('weather:set nope').ok).toBe(false);
    await world.advance({ ticks: 1 });
    const changes = ada.events().filter((e) => e.name === 'weather:changed');
    expect(changes.at(-1)?.data).toEqual({ id: 'test:rain', instant: false });
    const client = headlessClient({
      content: clientContent(world.server.project, 0, world.server.modules.contentTypes),
      modules: [[weatherClient, { fadeMs: 1000 }]],
    });
    client.effects(frame(0));
    client.receive({ t: 'event', name: 'weather:changed', data: { id: 'test:rain', instant: false } });
    expect(client.effects(frame(500)).screen.length).toBe(4);
    expect(client.effects(frame(1500)).screen.length).toBe(8);
    world.close();
  });

  it('holds a weather set on a map with a fixed one, until the server restarts', async () => {
    const world = await game({ weather: 'test:fog' });
    const current = () => world.server.modules.use('weather').current('test:map');
    expect(world.server.modules.use('weather').set('test:rain', 'test:map')).toBe(true);
    await world.advance({ seconds: 600 });
    expect(current()).toBe('test:rain');
    world.restart();
    expect(current()).toBe('test:fog');
    world.close();
  });

  it('rejects an unknown weather in the map property', async () => {
    await expect(game({ weather: 'test:hail' })).rejects.toThrow(/TW1212/);
  });
});
