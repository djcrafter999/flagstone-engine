import { headlessClient } from '@flagstone-engine/client';
import type { EntityId } from '@flagstone-engine/schema';
import { clientContent } from '@flagstone-engine/server';
import { asciiGame, startGame } from '@flagstone-engine/testkit';
import { describe, expect, it } from 'vitest';
import { type AudioBackend, type AudioVoice, createAudio } from '../src/client.ts';
import { audio } from '../src/server.ts';
import { placeSound } from '../src/shared.ts';

const ROOM = ['##########', '#........#', '#........#', '##########'];
const FILES = {
  'content/sounds/hit.json': { file: 'hit.wav', on: [{ event: 'test:hit', at: 'target' }] },
  'content/sounds/step.json': { files: ['step1.wav', 'step2.wav'], positional: false, volume: 0.5 },
  'content/sounds/town.json': { file: 'town.wav', channel: 'music' },
  'content/sounds/cave.json': { file: 'cave.wav', channel: 'music' },
};
const ASSETS = ['hit.wav', 'step1.wav', 'step2.wav', 'town.wav', 'cave.wav'];

interface Played {
  url: string;
  gain: number;
  pan: number;
  loop: boolean;
  channel: string;
  stopped: boolean;
  ramps: number[];
}

function fakeBackend() {
  const played: Played[] = [];
  const volumes = new Map<string, number>();
  let unlocked = false;
  const backend: AudioBackend = {
    get unlocked() {
      return unlocked;
    },
    unlock() {
      unlocked = true;
    },
    play(url, o) {
      const p: Played = { url, gain: o.gain, pan: o.pan, loop: o.loop, channel: o.channel, stopped: false, ramps: [] };
      played.push(p);
      const voice: AudioVoice = {
        setGain: (g) => p.ramps.push(g),
        stop: () => {
          p.stopped = true;
        },
        get ended() {
          return p.stopped;
        },
      };
      return voice;
    },
    setVolume: (c, v) => volumes.set(c, v),
    preload: () => {},
  };
  return { backend, played, volumes, unlock: () => backend.unlock() };
}

async function setup(properties: Record<string, unknown> = { music: 'test:town' }, cave: Record<string, unknown> = {}) {
  const spec = asciiGame(ROOM, {
    config: { modules: [[audio, {}]], server: { lingerMs: 0 } },
    files: FILES,
    properties,
    maps: { cave: { rows: ROOM, properties: { music: { sound: 'test:cave', volume: 0.5 } }, ...cave } },
  });
  const world = await startGame({ ...spec, assets: ASSETS.map((f) => `content/sounds/${f}`) });
  const fake = fakeBackend();
  const client = headlessClient({
    content: clientContent(world.server.project, 0, world.server.modules.contentTypes),
    modules: [[createAudio(() => fake.backend), {}]],
  });
  return { world, fake, client };
}

describe('audio', () => {
  it('fades with distance and pans', () => {
    expect(placeSound({ x: 0, y: 0, floor: 0 }, { x: 0, y: 0, floor: 0 }, 10)).toEqual({ gain: 1, pan: 0 });
    const right = placeSound({ x: 5, y: 0, floor: 0 }, { x: 0, y: 0, floor: 0 }, 10);
    expect(right.gain).toBeCloseTo(0.25);
    expect(right.pan).toBe(1);
    expect(placeSound({ x: 20, y: 0, floor: 0 }, { x: 0, y: 0, floor: 0 }, 10).gain).toBe(0);
  });

  it('serves sound files under their URLs and checks they exist', async () => {
    const { world } = await setup();
    const content = clientContent(world.server.project, 0, world.server.modules.contentTypes);
    expect(content.content['sounds']?.['test:hit']).toMatchObject({ file: '/game/assets/content/sounds/hit.wav' });
    world.close();
    const spec = asciiGame(ROOM, { config: { modules: [[audio, {}]] }, files: FILES });
    await expect(startGame(spec)).rejects.toThrow(/TW1078/);
  });

  it('plays map music after unlocking, cross-fades it on a map change, and plays cues and server sounds', async () => {
    const { world, fake, client } = await setup();
    const ada = await world.bot('ada');
    await world.advance({ ticks: 1 });
    for (const m of ada.received) client.receive(m);
    // Nothing before the player clicked.
    client.frame(0);
    expect(fake.played).toHaveLength(0);
    fake.unlock();
    client.frame(16);
    expect(fake.played.map((p) => [p.url, p.loop, p.channel])).toEqual([
      ['/game/assets/content/sounds/town.wav', true, 'music'],
    ]);
    // A hit on the player itself is at full volume.
    client.receive({ t: 'event', name: 'test:hit', data: { target: ada.self().id } });
    expect(fake.played.at(-1)).toMatchObject({ url: '/game/assets/content/sounds/hit.wav', gain: 1, pan: 0 });
    // At an entity this player does not see: nothing, for a cue and for a sound from the server.
    const heard = fake.played.length;
    client.receive({ t: 'event', name: 'test:hit', data: { target: 9999 } });
    client.receive({ t: 'event', name: 'audio:play', data: { id: 'test:hit', at: 9999 } });
    expect(fake.played).toHaveLength(heard);
    world.server.modules.use('audio').play('test:step', null);
    await world.advance({ ticks: 1 });
    for (const m of ada.received.slice(-5)) if (m.t === 'event' && m.name === 'audio:play') client.receive(m);
    expect(fake.played.at(-1)?.gain).toBe(0.5);
    expect(fake.played.at(-1)?.url).toMatch(/step[12]\.wav$/);
    // To the cave: the town music fades out, the cave's comes in at half volume.
    client.receive({
      t: 'enter',
      mapId: 'test:cave',
      instance: 'shared',
      self: ada.self().id,
      tick: 5,
      map: {
        width: 10,
        height: 4,
        tileSize: 16,
        floors: [0],
        tilesets: [],
        layers: [],
        properties: { music: { sound: 'test:cave', volume: 0.5 } },
      },
      entities: [],
      chunkRefs: [],
    });
    expect(fake.played[0]?.stopped).toBe(true);
    expect(fake.played.at(-1)).toMatchObject({ url: '/game/assets/content/sounds/cave.wav', loop: true });
    expect(fake.played.at(-1)?.ramps).toEqual([0.5]);
    world.close();
  });

  it('a sound at a point on a perParty map reaches the players at that point (flagstone-engine#20)', async () => {
    const { world } = await setup(undefined, { instancePolicy: 'own' });
    // As perParty does: each player gets a copy of the cave of their own.
    world.server.world.instances.registerPolicy('own', (r) => `own-${r.entity}`);
    const [ada, bob] = await world.bots('ada', 'bob');
    if (ada === undefined || bob === undefined) throw new Error('no bots');
    world.command('teleport ada 3 1 0 test:cave');
    await ada.waitFor(() => ada.mapId() === 'test:cave', { what: 'the cave' });
    expect(world.server.world.instanceOf(ada.self().id as EntityId)?.instanceKey).toBe(`own-${ada.self().id}`);
    const before = { ada: ada.events().length, bob: bob.events().length };
    expect(world.server.modules.use('audio').play('test:hit', { x: 3, y: 1, floor: 0, map: 'test:cave' })).toBe(true);
    await world.advance({ ticks: 2 });
    const names = (b: typeof ada, from: number) =>
      b
        .events()
        .slice(from)
        .map((e) => e.name);
    expect(names(ada, before.ada)).toContain('audio:play');
    // Bob is in the town, not on the cave map.
    expect(names(bob, before.bob)).not.toContain('audio:play');
    world.close();
  });

  it('a sound at a point with an instance stays in that copy of the map', async () => {
    const { world } = await setup(undefined, { instancePolicy: 'own' });
    world.server.world.instances.registerPolicy('own', (r) => `own-${r.entity}`);
    const [ada, bob] = await world.bots('ada', 'bob');
    if (ada === undefined || bob === undefined) throw new Error('no bots');
    for (const b of [ada, bob]) {
      world.command(`teleport ${b.name} 3 1 0 test:cave`);
      await b.waitFor(() => b.mapId() === 'test:cave', { what: 'the cave' });
    }
    const heard = (b: typeof ada) => b.events().filter((e) => e.name === 'audio:play').length;
    const { play } = world.server.modules.use('audio');
    const at = { x: 3, y: 1, floor: 0, map: 'test:cave' };
    expect(play('test:hit', { ...at, instance: `own-${ada.self().id}` })).toBe(true);
    await world.advance({ ticks: 2 });
    expect([heard(ada), heard(bob)]).toEqual([1, 0]);
    // Without it: every copy. A copy that is not running: nobody.
    expect(play('test:hit', at)).toBe(true);
    expect(play('test:hit', { ...at, instance: 'own-0' })).toBe(false);
    await world.advance({ ticks: 2 });
    expect([heard(ada), heard(bob)]).toEqual([2, 1]);
    world.close();
  });

  it('keeps volume settings', async () => {
    const { world, fake, client } = await setup();
    client.use('audio').setVolume('music', 0.2);
    expect(client.use('audio').volumes().music).toBe(0.2);
    expect(fake.volumes.get('music')).toBe(0.2);
    world.close();
  });
});
