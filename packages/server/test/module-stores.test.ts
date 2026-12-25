import { defineModule } from '@flagstone-engine/sim';
import { asciiGame, projectOf, startGame } from '@flagstone-engine/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { defineServer, GameServer, type ModuleStore, type SaveBatch, SqliteStorage } from '../src/index.ts';

let store: ModuleStore;
let savedStore: ModuleStore;
let atSetup: () => void = () => {};
let saveNow: () => boolean = () => false;
const notes = defineServer(defineModule({ id: 'notes', version: '1.0.0' }), (ctx) => {
  ({ store, savedStore } = ctx);
  saveNow = () => ctx.saveNow([]);
  atSetup();
});
const spec = () =>
  asciiGame(['####', '#..#', '####'], {
    persistence: { tiles: true, entities: true },
    config: { modules: [[notes, {}]], server: { saveIntervalMs: 1000, lingerMs: 0 } },
  });

/** `fail` makes the next saves throw after writing everything, so SQLite rolls them back. */
class Failing extends SqliteStorage {
  fail = false;
  constructor() {
    super({ path: ':memory:' });
  }
  override save(batch: SaveBatch, now: number): void {
    const { fail } = this;
    const set = [...(batch.store?.set ?? [])];
    const failing = {
      *[Symbol.iterator]() {
        yield* set;
        throw new Error('disk full');
      },
    } as unknown as typeof set;
    super.save(fail ? { ...batch, store: { set: failing, removed: batch.store?.removed ?? [] } } : batch, now);
  }
}

/** A storage written for an earlier version: it ignores a batch's `store`. */
class OldStorage extends SqliteStorage {
  override readonly savesStore = false;
  override save({ characters = [], instances = [] }: SaveBatch, now: number): void {
    super.save({ characters, instances }, now);
  }
}

afterEach(() => {
  atSetup = () => {};
});

describe('ctx.savedStore', () => {
  it('writes with the next save; both stores see the write before', async () => {
    const storage = new SqliteStorage({ path: ':memory:' });
    const world = await startGame(spec(), { storage });
    store.set('a', 1);
    store.set('c', 1);
    const value = { n: 2 };
    savedStore.set('b', value);
    savedStore.delete('a');
    value.n = 99;
    for (const s of [store, savedStore]) {
      expect(s.get('a')).toBeUndefined();
      expect(s.get('b')).toEqual({ n: 2 });
      expect(s.keys()).toEqual(['b', 'c']);
      expect(s.keys('b')).toEqual(['b']);
      expect(s.keys('a')).toEqual([]);
    }
    expect(storage.kvKeys('notes')).toEqual(['a', 'c']);
    // The interval save writes them although nothing else changed.
    await world.advance({ ms: 1000 });
    expect(storage.kvKeys('notes')).toEqual(['b', 'c']);
    expect(storage.kvGet('notes', 'b')).toEqual({ n: 2 });
    expect(world.server.save()).toBe(0);
    expect(savedStore.keys()).toEqual(['b', 'c']);
    world.close();
    storage.close();
  });

  it('of two writes to one key, the later one wins, whichever store it used', async () => {
    const storage = new SqliteStorage({ path: ':memory:' });
    const world = await startGame(spec(), { storage });
    savedStore.set('a', 'saved');
    store.set('a', 'direct');
    savedStore.set('b', 'saved');
    store.delete('b');
    store.set('c', 'direct');
    savedStore.set('c', 'saved');
    expect(['a', 'b', 'c'].map((k) => savedStore.get(k))).toEqual(['direct', undefined, 'saved']);
    world.server.save();
    expect(['a', 'b', 'c'].map((k) => storage.kvGet('notes', k))).toEqual(['direct', undefined, 'saved']);
    world.close();
    storage.close();
  });

  it('commits with the map, and a failed save keeps both for the next one', async () => {
    const storage = new Failing();
    const world = await startGame(spec(), { storage });
    const map = world.instance();
    storage.fail = true;
    map?.setTile(1, 1, 0, 'ground', 2);
    savedStore.set('wall', true);
    expect(saveNow()).toBe(false);
    expect(storage.loadInstance('test:map', 'shared')?.tiles ?? []).toEqual([]);
    expect(storage.kvKeys('notes')).toEqual([]);
    expect(savedStore.get('wall')).toBe(true);
    storage.fail = false;
    expect(saveNow()).toBe(true);
    expect(storage.loadInstance('test:map', 'shared')?.tiles).toHaveLength(1);
    expect(storage.kvGet('notes', 'wall')).toBe(true);
    world.close();
    storage.close();
  });

  it('a save asked for during setup waits until the maps are tracked', () => {
    const storage = new SqliteStorage({ path: ':memory:' });
    atSetup = () => {
      savedStore.set('ready', true);
      expect(saveNow()).toBe(true);
    };
    const server = new GameServer({ project: projectOf(spec()), storage });
    expect(storage.kvKeys('notes')).toEqual([]);
    server.tick();
    expect(storage.kvKeys('notes')).toEqual(['ready']);
    server.close();
    storage.close();
  });

  it('writes at once to a storage that does not take the store with a save', async () => {
    const storage = new OldStorage({ path: ':memory:' });
    const world = await startGame(spec(), { storage });
    savedStore.set('a', 1);
    expect(storage.kvGet('notes', 'a')).toBe(1);
    savedStore.delete('a');
    expect(storage.kvKeys('notes')).toEqual([]);
    world.close();
    storage.close();
  });

  it('refuses a value that is not JSON', async () => {
    const world = await startGame(spec());
    expect(() => savedStore.set('a', undefined)).toThrow(/not JSON/);
    expect(savedStore.keys()).toEqual([]);
    world.close();
  });
});
