import type { EntityId, MapId } from '@flagstone-engine/schema';
import { defineModule, type MapInstance, Name, Position, Transient, Unsaved } from '@flagstone-engine/sim';
import { asciiGame, projectOf, startGame, type TestWorld } from '@flagstone-engine/testkit';
import { describe, expect, it } from 'vitest';
import {
  defineServer,
  GameServer,
  type InstanceSave,
  type SaveBatch,
  type SavedEntity,
  type SavedTileOverride,
  SqliteStorage,
} from '../src/index.ts';

const ROOM = ['##########', '#........#', '#........#', '#........#', '#........#', '##########'];
const MAP = 'test:map' as MapId;
const CAVE = 'test:cave' as MapId;
const persistence = { tiles: true, entities: true };
const spec = (over: { tiles?: boolean; entities?: boolean } = persistence) =>
  asciiGame(ROOM, {
    persistence: over,
    maps: { cave: { rows: ROOM, persistence } },
    config: { server: { saveIntervalMs: 3_600_000, lingerMs: 0 } },
  });

/** Records what each save wrote of the instances; `fail` makes the next saves throw. */
class Recorder extends SqliteStorage {
  readonly writes: (readonly InstanceSave[])[] = [];
  fail = false;
  constructor(path = ':memory:') {
    super({ path });
  }
  override save(batch: SaveBatch, now: number): void {
    if (this.fail) throw new Error('disk full');
    super.save(batch, now);
    this.writes.push(batch.instances ?? []);
  }
}

/** A storage written for 1.2: it knows nothing of partial saves. */
class OldStorage extends SqliteStorage {
  override readonly savesChanges = false;
  override save(batch: SaveBatch, now: number): void {
    const instances = (batch.instances ?? []).map(({ mapId, instance, entities, tiles }) => ({
      mapId,
      instance,
      ...(entities ? { entities } : {}),
      ...(tiles ? { tiles } : {}),
    }));
    super.save({ ...batch, instances }, now);
  }
}

const at = (world: TestWorld, map = MAP): MapInstance => {
  const i = world.server.world.instance(map);
  if (i === undefined) throw new Error(`no instance of ${map}`);
  return i;
};
const put = (i: MapInstance, name: string, x: number, y = 1): EntityId => {
  const id = i.entities.create();
  i.entities.set(id, Position, { x, y, floor: 0, facing: 'south' });
  i.entities.set(id, Name, { name });
  return id;
};
const things = (entities: readonly SavedEntity[]): string[] =>
  entities.map((e) => `${JSON.stringify(e.components[Name.id]?.data)}@${e.x},${e.y}`).sort();
const live = (i: MapInstance): string[] =>
  i.entities
    .ids()
    .filter((id) => !i.entities.has(id, Transient) && !i.entities.has(id, Unsaved))
    .map((id) => {
      const p = i.entities.get(id, Position);
      return `${JSON.stringify(i.entities.get(id, Name))}@${p?.x},${p?.y}`;
    })
    .sort();
const cells = (tiles: readonly SavedTileOverride[]): string[] =>
  tiles.map((t) => `${t.floor}/${t.layer}/${t.x},${t.y}=${t.tile}`).sort();
function expectStored(storage: SqliteStorage, i: MapInstance): void {
  const record = storage.loadInstance(i.mapId, i.instanceKey);
  expect(cells(record?.tiles ?? [])).toEqual(cells(i.tileOverrides()));
  expect(things(record?.entities ?? [])).toEqual(live(i));
}

describe('saving what changed', () => {
  it('writes the changed tiles and entities, not the others', async () => {
    const storage = new Recorder();
    const world = await startGame(spec(), { storage });
    const map = at(world);
    for (let x = 1; x <= 8; x++) map.setTile(x, 4, 0, 'ground', 2);
    const ids = ['a', 'b', 'c'].map((n, i) => put(map, n, i + 1));
    world.server.save();
    storage.writes.length = 0;

    map.setTile(1, 3, 0, 'ground', 2);
    map.clearTile(2, 4, 0, 'ground');
    map.entities.set(ids[1] as EntityId, Name, { name: 'B' });
    map.entities.destroy(ids[2] as EntityId);
    await world.advance({ ticks: 1 });
    expect(world.server.save()).toBe(1);
    expect(storage.writes).toEqual([
      [
        {
          mapId: 'test:map',
          instance: 'shared',
          tileChanges: {
            set: [{ floor: 0, layer: 'ground', x: 1, y: 3, tile: 2 }],
            removed: [{ floor: 0, layer: 'ground', x: 2, y: 4 }],
          },
          entityChanges: { set: [expect.objectContaining({ key: 'e2', x: 2 })], removed: ['e3'] },
        },
      ],
    ]);
    expectStored(storage, map);
    // Nothing changed since: nothing is written, also after a restart.
    expect(world.server.save()).toBe(0);
    world.restart();
    await world.advance({ ticks: 2 });
    expect(world.server.save()).toBe(0);
    world.close();
  });

  it('does not save an instance for its players, NPCs and effects', async () => {
    const storage = new Recorder();
    const world = await startGame(spec(), { storage });
    const alice = await world.bot('alice');
    await alice.step('east');
    const npc = put(at(world), 'npc', 4);
    at(world).entities.set(npc, Unsaved, {});
    at(world).entities.set(at(world).spawnTransient(60_000), Name, { name: 'spark' });
    await world.advance({ ticks: 1 });
    world.server.save();
    expect(storage.writes.at(-1)).toEqual([]);
    // One that was saved and no longer is goes from the database.
    const crate = put(at(world), 'crate', 5);
    world.server.save();
    at(world).entities.set(crate, Unsaved, {});
    world.server.save();
    expect(storage.writes.at(-1)).toMatchObject([{ entityChanges: { set: [], removed: ['e1'] } }]);
    world.close();
  });

  it('keeps the changes of a failed save for the next one', async () => {
    const storage = new Recorder();
    const world = await startGame(spec(), { storage });
    const map = at(world);
    const gone = put(map, 'gone', 1);
    map.setTile(1, 4, 0, 'ground', 2);
    world.server.save();
    storage.fail = true;
    map.entities.destroy(gone);
    put(map, 'new', 2);
    map.clearTile(1, 4, 0, 'ground');
    map.setTile(2, 4, 0, 'ground', 2);
    expect(world.server.save()).toBe(0);
    storage.fail = false;
    map.setTile(3, 4, 0, 'ground', 2);
    expect(world.server.save()).toBe(1);
    expectStored(storage, map);
    world.close();
  });

  it('loads a world saved whole by 1.2 and gives new entities keys of their own', async () => {
    const storage = new Recorder();
    const entity = (n: number): SavedEntity => ({
      key: `e${n}`,
      x: 1 + (n % 8),
      y: 1,
      floor: 0,
      components: {
        [Name.id]: { version: 1, data: { name: `old ${n}` } },
        [Position.id]: { version: 1, data: { x: 1 + (n % 8), y: 1, floor: 0, facing: 'south' } },
      },
    });
    const tiles = [
      { floor: 0, layer: 'ground', x: 3, y: 4, tile: 2 },
      // The template has this tile by now, and has no such place or layer.
      { floor: 0, layer: 'ground', x: 4, y: 4, tile: 1 },
      { floor: 0, layer: 'ground', x: 99, y: 4, tile: 2 },
      { floor: 0, layer: 'zzz', x: 4, y: 4, tile: 2 },
    ];
    const entities = Array.from({ length: 12 }, (_, i) => entity(i + 1));
    storage.save({ instances: [{ mapId: MAP, instance: 'shared', entities, tiles }] }, 1);
    const world = await startGame(spec(), { storage });
    expect(live(at(world))).toEqual(things(entities));
    expect(at(world).tileOverrides()).toHaveLength(1);
    put(at(world), 'new', 5, 3);
    world.server.save();
    expect(storage.writes.at(-1)).toMatchObject([
      {
        entityChanges: { set: [{ key: 'e13' }], removed: [] },
        tileChanges: { set: [], removed: tiles.slice(1).map(({ tile: _, ...c }) => c) },
      },
    ]);
    expectStored(storage, at(world));
    world.close();
  });

  it('keeps a saved component of a module that is off, also when its entity changes', async () => {
    const storage = new Recorder();
    const components = {
      'mod:gone': { version: 3, data: { x: 1 } },
      [Name.id]: { version: 1, data: { name: 'box' } },
      [Position.id]: { version: 1, data: { x: 2, y: 1, floor: 0, facing: 'south' } },
    };
    const entities = [{ key: 'e1', x: 2, y: 1, floor: 0, components }];
    storage.save({ instances: [{ mapId: MAP, instance: 'shared', entities }] }, 1);
    const world = await startGame(spec(), { storage });
    const [box] = at(world).entities.with(Name);
    at(world).entities.set(box as EntityId, Name, { name: 'crate' });
    world.server.save();
    expect(storage.loadInstance(MAP, 'shared')?.entities[0]?.components).toEqual({
      ...components,
      [Name.id]: { version: 1, data: { name: 'crate' } },
    });
    world.close();
  });

  it('replaces the whole state after a time without persistence', async () => {
    const storage = new Recorder();
    const world = await startGame(spec(), { storage });
    const map = at(world);
    const old = put(map, 'old', 1);
    map.setTile(1, 4, 0, 'ground', 2);
    world.server.save();
    const settings = map.map.meta as { persistence: { tiles: boolean; entities: boolean } };
    settings.persistence = { tiles: false, entities: false };
    map.entities.destroy(old);
    put(map, 'quiet', 2);
    map.clearTile(1, 4, 0, 'ground');
    map.setTile(2, 4, 0, 'ground', 2);
    expect(world.server.save()).toBe(0);
    settings.persistence = persistence;
    put(map, 'new', 3);
    map.setTile(3, 4, 0, 'ground', 2);
    world.server.save();
    expect(storage.writes.at(-1)).toMatchObject([{ entities: [{}, {}], tiles: [{}, {}] }]);
    expectStored(storage, map);
    world.close();
  });

  it('sends whole states to a storage that does not take changes', async () => {
    const storage = new OldStorage({ path: ':memory:' });
    const world = await startGame(spec(), { storage });
    const map = at(world);
    const a = put(map, 'a', 1);
    put(map, 'b', 2);
    map.setTile(1, 4, 0, 'ground', 2);
    world.server.save();
    map.setTile(2, 4, 0, 'ground', 2);
    world.server.save();
    expectStored(storage, map);
    map.entities.destroy(a);
    world.server.save();
    expectStored(storage, map);
    world.close();
  });

  it('forgets a reset instance and saves what comes after', async () => {
    const storage = new Recorder();
    const world = await startGame(spec(), { storage });
    const map = at(world);
    put(map, 'a', 1);
    map.setTile(1, 4, 0, 'ground', 2);
    world.server.save();
    put(map, 'unsaved', 2);
    expect(world.server.resetInstance(MAP, 'shared')).toBe(true);
    await world.advance({ ticks: 1 });
    world.server.save();
    expect(storage.loadInstance(MAP, 'shared')?.entities ?? []).toEqual([]);
    put(map, 'b', 3);
    map.setTile(2, 4, 0, 'ground', 2);
    world.server.save();
    expectStored(storage, map);
    world.close();
  });

  it('an instance that opens again before its last save is written goes on from it', () => {
    const storage = new Recorder();
    const server = new GameServer({ project: projectOf(spec()), storage });
    const { instances } = server.world;
    const first = instances.create(MAP, 'house');
    put(first, 'a', 1);
    first.setTile(1, 4, 0, 'ground', 2);
    server.save();
    first.clearTile(1, 4, 0, 'ground');
    first.setTile(2, 4, 0, 'ground', 2);
    put(first, 'b', 2);
    storage.fail = true;
    instances.release(MAP, 'house');
    const second = instances.create(MAP, 'house');
    expect(live(second)).toEqual(['{"name":"a"}@1,1', '{"name":"b"}@2,1']);
    expect(second.tileOverrides()).toMatchObject([{ x: 2, y: 4 }]);
    put(second, 'c', 3);
    storage.fail = false;
    server.save();
    expectStored(storage, second);
    server.close();
    storage.close();
  });

  it("restores a copy made again under its key before the modules' listeners fill it", async () => {
    const found: string[][] = [];
    const fill = defineServer(defineModule({ id: 'fill', version: '1.0.0' }), (ctx) => {
      ctx.onInstanceCreated((instance) => {
        found.push(live(instance));
        if (instance.entities.with(Name).length > 0) return;
        put(instance, 'table', 2);
        instance.setTile(3, 3, 0, 'ground', 2);
      });
      return {};
    });
    const world = await startGame(
      asciiGame(ROOM, {
        config: { modules: [[fill, {}]], server: { saveIntervalMs: 3_600_000, lingerMs: 0 } },
        maps: { cave: { rows: ROOM, persistence } },
      }),
    );
    for (let visit = 0; visit < 3; visit++) {
      const { instances } = world.server.world;
      const copy = instances.create(CAVE, 'home');
      expect(live(copy)).toEqual(['{"name":"table"}@2,1']);
      expect(cells(copy.tileOverrides())).toEqual(['0/ground/3,3=2']);
      expect(instances.release(CAVE, 'home')).toBe(true);
      await world.advance({ ticks: 2 });
      // Also after a restart, when the copy comes from the database.
      if (visit === 1) world.restart();
    }
    expect(found).toEqual([[], ['{"name":"table"}@2,1'], ['{"name":"table"}@2,1']]);
    world.close();
  });

  it('holds exactly the live world after any mix of changes, failed saves and restarts', async () => {
    let seed = 117;
    const rand = (n: number): number => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return Math.floor((seed / 2 ** 32) * n);
    };
    const storage = new Recorder();
    const world = await startGame(spec(), { storage });
    for (let round = 0; round < 300; round++) {
      for (let n = rand(6); n >= 0; n--) {
        const here = at(world, rand(2) === 0 ? MAP : CAVE);
        const there = at(world, here.mapId === MAP ? CAVE : MAP);
        const ids = here.entities.with(Name);
        const id = ids[rand(ids.length)];
        const roll = rand(10);
        if (roll < 3) here.setTile(1 + rand(8), 1 + rand(4), 0, 'ground', 1 + rand(3));
        else if (roll < 4) here.clearTile(1 + rand(8), 1 + rand(4), 0, 'ground');
        else if (roll < 6 || id === undefined) put(here, `t${round}`, 1 + rand(8), 1 + rand(4));
        else if (roll < 7) here.entities.set(id, Name, { name: `r${round}` });
        else if (roll < 8) here.entities.destroy(id);
        else if (roll < 9) there.entities.adopt(id, here.entities.extract(id));
        else here.entities.set(id, Unsaved, {});
      }
      if (rand(3) === 0) await world.advance({ ticks: 1 });
      storage.fail = rand(4) === 0;
      world.server.save();
      const failed = storage.fail;
      storage.fail = false;
      if (failed) continue;
      expectStored(storage, at(world));
      expectStored(storage, at(world, CAVE));
      if (rand(10) === 0) world.restart();
    }
    world.close();
  });
});
