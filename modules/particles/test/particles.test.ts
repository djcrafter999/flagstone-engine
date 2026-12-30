import { type EffectItem, headlessClient } from '@flagstone-engine/client';
import { clientContent } from '@flagstone-engine/server';
import { asciiGame, startGame, type TestWorld } from '@flagstone-engine/testkit';
import { describe, expect, it } from 'vitest';
import { particles as particlesClient } from '../src/client.ts';
import { particles } from '../src/server.ts';
import { cueTarget, Emitters, ParticleDefSchema, prepare, steady } from '../src/shared.ts';

const ROOM = ['##########', '#........#', '#........=', '##########'];
const FILES = {
  'content/particles/smoke.json': { rate: 20, lifetimeMs: 1000, speed: 1, direction: 0, spread: 30 },
  'content/particles/sparks.json': {
    rate: 0,
    burst: 8,
    lifetimeMs: 400,
    colors: ['#ffff00', '#ff0000'],
    on: [{ event: 'test:hit', at: 'target' }],
  },
  'content/particles/warning.json': { rate: 0, burst: 5, essential: true, on: [{ event: 'test:warn', at: 'target' }] },
  'content/tilesets/tiles.tileset.json': {
    image: 'tiles.png',
    columns: 2,
    count: 4,
    tiles: {
      '1': { blocksMove: true, blocksSight: true },
      '3': { blocksMove: true, properties: { particles: 'test:smoke' } },
    },
  },
};
const CHIMNEY = { id: 'chimney', type: 'emitter', x: 5, y: 1, props: { particles: 'test:smoke' } };

async function game() {
  return startGame(
    asciiGame(ROOM, {
      config: { modules: [[particles, {}]], server: { lingerMs: 0 } },
      files: FILES,
      entities: [CHIMNEY],
    }),
  );
}

function clientOf(
  world: TestWorld,
  received: readonly Parameters<ReturnType<typeof headlessClient>['receive']>[0][],
  reducedMotion = false,
) {
  const content = clientContent(world.server.project, 0, world.server.modules.contentTypes);
  const client = headlessClient({ content, modules: [[particlesClient, {}]], reducedMotion });
  for (const m of received) client.receive(m);
  return client;
}

const frame = (nowMs: number) => ({
  nowMs,
  tileSize: 16,
  zoom: 1,
  originX: 0,
  originY: 0,
  width: 160,
  height: 64,
  bounds: { x0: -1, y0: -1, x1: 11, y1: 5 },
  mapId: 'test:map',
  floor: 0,
  highestFloor: 0,
  underRoof: false,
});

describe('particles: emitters', () => {
  const smoke = prepare(
    ParticleDefSchema.parse({ rate: 10, lifetimeMs: 1000, lifetimeSpread: 0, speed: 2, spread: 0 }),
  );

  it('are a pure function of seed and time', () => {
    const a: EffectItem[] = [];
    const b: EffectItem[] = [];
    steady(smoke, 7, 5000, { x: 1, y: 1, floor: 0 }, a, 100);
    steady(smoke, 7, 5000, { x: 1, y: 1, floor: 0 }, b, 100);
    expect(a).toEqual(b);
    // One born every 100 ms, each living 1 s.
    expect(a.length).toBe(10);
    // Straight up at 2 tiles per second.
    for (const p of a) if (p.kind === 'rect') expect(p.y).toBeLessThan(1);
  });

  it('respect the frame limit', () => {
    const out: EffectItem[] = [];
    steady(smoke, 7, 5000, { x: 1, y: 1, floor: 0 }, out, 3);
    expect(out).toHaveLength(3);
  });

  it('find cue targets', () => {
    expect(cueTarget({ event: 'e', at: 'target' }, { target: 5 })).toBe(5);
    expect(cueTarget({ event: 'e', at: '.' }, { x: 1, y: 2, floor: 0 })).toEqual({ x: 1, y: 2, floor: 0 });
    expect(cueTarget({ event: 'e', at: 'caster', when: { skill: 'a' } }, { caster: 3, skill: 'b' })).toBeUndefined();
  });
});

describe('particles module', () => {
  it('draws placed and tile emitters on server time and bursts on cues and on the server', async () => {
    const world = await game();
    const instance = world.instance();
    expect(instance?.entities.with(Emitters)).toHaveLength(1);
    const ada = await world.bot('ada');
    await world.advance({ seconds: 2 });
    const client = clientOf(world, ada.received);
    client.setClock(2000);
    const steadyItems = client.effects(frame(0)).world;
    // Two emitters (the chimney and the window tile), about 20 particles each.
    expect(steadyItems.length).toBeGreaterThan(30);
    expect(steadyItems.length).toBeLessThan(50);
    // Same server time, same particles on another client.
    const other = clientOf(world, ada.received);
    other.setClock(2000);
    expect(other.effects(frame(999)).world).toEqual(steadyItems);

    client.receive({ t: 'event', name: 'test:hit', data: { target: ada.self().id } });
    const withBurst = client.effects(frame(100)).world.length;
    expect(withBurst).toBe(steadyItems.length + 8);
    expect(client.effects(frame(2000)).world.length).toBe(steadyItems.length);

    expect(world.server.modules.use('particles').burst('test:sparks', { x: 2, y: 2, floor: 0, map: 'test:map' })).toBe(
      true,
    );
    await world.advance({ ticks: 2 });
    const burst = ada.events().find((e) => e.name === 'particles:burst');
    expect(burst?.data).toEqual({ id: 'test:sparks', at: { x: 2, y: 2, floor: 0 } });
    world.close();
  });

  it('draws only essential ones with less motion', async () => {
    const world = await game();
    const ada = await world.bot('ada');
    await world.advance({ seconds: 2 });
    const client = clientOf(world, ada.received, true);
    client.setClock(2000);
    expect(client.effects(frame(0)).world).toHaveLength(0);
    client.receive({ t: 'event', name: 'test:hit', data: { target: ada.self().id } });
    expect(client.effects(frame(10)).world).toHaveLength(0);
    client.receive({ t: 'event', name: 'test:warn', data: { target: ada.self().id } });
    expect(client.effects(frame(20)).world).toHaveLength(5);
    world.close();
  });

  it('attaches emitters to entities', async () => {
    const world = await game();
    const ada = await world.bot('ada');
    const api = world.server.modules.use('particles');
    expect(api.attach(ada.self().id, 'test:smoke')).toBe(true);
    expect(api.attach(ada.self().id, 'test:nothing')).toBe(false);
    await world.advance({ ticks: 1 });
    expect(ada.self().components['particles:emitters']).toEqual({ ids: ['test:smoke'] });
    api.detach(ada.self().id, 'test:smoke');
    await world.advance({ ticks: 1 });
    expect(ada.self().components['particles:emitters']).toEqual({ ids: [] });
    world.close();
  });
});
