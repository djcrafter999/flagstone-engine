import type { MapId } from '@flagstone-engine/schema';
import { ComponentRegistry, defineComponent, Name, Position } from '@flagstone-engine/sim';
import { asciiGame, startGame } from '@flagstone-engine/testkit';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { restoreComponents } from '../src/persistence.ts';

const ROOM = ['#######', '#.....#', '#.....#', '#######'];

const HpV1 = defineComponent({
  id: 'test:hp',
  schema: z.strictObject({ hp: z.number() }),
  version: 1,
  persist: true,
  sync: 'owner',
});
const HpV2 = defineComponent({
  id: 'test:hp',
  schema: z.strictObject({ current: z.number(), max: z.number() }),
  version: 2,
  persist: true,
  sync: 'owner',
  migrate: (data, from) => {
    if (from !== 1) throw new Error(`cannot migrate from v${from}`);
    const old = HpV1.schema.parse(data);
    return { current: old.hp, max: old.hp };
  },
});

describe('restoreComponents', () => {
  it('migrates, keeps what it cannot use, and drops what does not fit', () => {
    const registry = new ComponentRegistry();
    registry.register(HpV2);
    const r = restoreComponents(
      {
        'test:hp': { version: 1, data: { hp: 7 } },
        'core:name': { version: 1, data: { name: 'Ada' } },
        'core:sprite': { version: 1, data: { wrong: true } },
        'core:movement': { version: 2, data: {} },
        'mod:gone': { version: 3, data: { x: 1 } },
        'core:blocker': { version: 9, data: {} },
      },
      registry,
    );
    expect(r.values).toEqual([
      [Name, { name: 'Ada' }],
      [HpV2, { current: 7, max: 7 }],
    ]);
    expect(r.kept).toEqual({ 'mod:gone': { version: 3, data: { x: 1 } }, 'core:blocker': { version: 9, data: {} } });
    expect(r.problems).toEqual([
      'core:blocker: saved as v9, newer than v1; kept unchanged',
      'core:sprite: v1 data does not match the schema; dropped',
      'mod:gone: not registered; kept unchanged',
    ]);
  });

  it('drops a component whose version moved on without migrate()', () => {
    const registry = new ComponentRegistry();
    registry.register({ ...HpV2, migrate: undefined });
    expect(restoreComponents({ 'test:hp': { version: 1, data: { hp: 1 } } }, registry).problems).toEqual([
      'test:hp: saved as v1, now v2, and no migrate(); dropped',
    ]);
  });
});

describe('GameServer saves', () => {
  it('saves a moved character once per save interval, and only when something changed', async () => {
    const world = await startGame(asciiGame(ROOM, { config: { server: { saveIntervalMs: 2000 } } }));
    const alice = await world.bot('alice');
    const id = () => world.storage.characterByName('alice');
    const before = id()?.savedAt;
    expect(await alice.step('east')).toEqual({ ok: true });
    await world.advance({ ticks: 40 - (world.tick % 40) - 1 });
    expect(id()?.x).toBe(1);
    await world.advance({ ticks: 1 });
    expect(id()?.x).toBe(2);
    const saved = id()?.savedAt;
    expect(saved).not.toBe(before);
    await world.advance({ ticks: 40 });
    expect(id()?.savedAt).toBe(saved);
    world.close();
  });

  it('saves on logout and keeps unknown components across a save', async () => {
    const world = await startGame(asciiGame(ROOM, { config: { server: { lingerMs: 0 } } }));
    const alice = await world.bot('alice');
    alice.close();
    const record = world.storage.characterByName('alice');
    if (record === undefined) throw new Error('no record');
    world.storage.save({ characters: [{ ...record, components: { 'mod:gone': { version: 1, data: 5 } } }] }, 1);
    const again = await world.bot('alice');
    expect(await again.step('east')).toEqual({ ok: true });
    again.close();
    expect(world.storage.characterByName('alice')).toMatchObject({
      x: 2,
      components: { 'mod:gone': { version: 1, data: 5 }, 'core:position': { version: 1, data: { x: 2, y: 1 } } },
    });
    world.close();
  });

  it('loads a character saved with component v1 under v2 (M3 acceptance: migration)', async () => {
    const world = await startGame(asciiGame(ROOM, { config: { server: { lingerMs: 0 } } }));
    world.server.world.components.register(HpV1);
    const alice = await world.bot('alice');
    const instance = world.server.world.instance('test:map' as MapId);
    instance?.entities.set(alice.self().id as never, HpV1, { hp: 12 });
    await world.advance({ ticks: 1 });
    world.restart();
    expect(world.storage.characterByName('alice')?.components['test:hp']).toEqual({ version: 1, data: { hp: 12 } });
    world.server.world.components.register(HpV2);
    const back = await world.bot('alice');
    expect(back.self().components['test:hp']).toEqual({ current: 12, max: 12 });
    back.close();
    expect(world.storage.characterByName('alice')?.components['test:hp']).toEqual({
      version: 2,
      data: { current: 12, max: 12 },
    });
    world.close();
  });

  it('restores tile overrides and entities (not transient ones) of maps that persist them', async () => {
    const world = await startGame(asciiGame(ROOM, { persistence: { tiles: true, entities: true } }));
    const instance = world.server.world.instance('test:map' as MapId);
    if (instance === undefined) throw new Error('no instance');
    instance.setTile(3, 2, 0, 'ground', 2);
    const chest = instance.entities.create();
    instance.entities.set(chest, Position, { x: 5, y: 1, floor: 0, facing: 'south' });
    instance.entities.set(chest, Name, { name: 'chest' });
    const spark = instance.spawnTransient(60_000);
    instance.entities.set(spark, Position, { x: 4, y: 1, floor: 0, facing: 'south' });
    instance.entities.set(spark, Name, { name: 'spark' });
    await world.advance({ ticks: 1 });
    world.restart();
    const after = world.server.world.instance('test:map' as MapId);
    expect(after?.tileOverrides()).toEqual([{ x: 3, y: 2, floor: 0, layer: 'ground', tile: 2 }]);
    const names = after?.entities.ids().map((id) => after.entities.get(id, Name)?.name);
    expect(names).toEqual(['chest']);
    world.close();
  });
});
