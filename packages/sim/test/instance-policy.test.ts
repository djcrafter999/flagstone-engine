import type { EntityId, MapId } from '@flagstone-engine/schema';
import { describe, expect, it, vi } from 'vitest';
import { createWorld, type InstanceRequest, Position, spawnCharacter } from '../src/index.ts';
import { asciiGame, START_MAP } from './fixture.ts';

const CAVE = 'test:cave' as MapId;

/** Town with a portal at (3,0) to the cave; the cave uses the `byChar` policy (one instance per character). */
function setup() {
  const project = asciiGame(['#....#'], {
    entities: [{ id: 'door', type: 'portal', x: 3, y: 0, props: { to: { map: 'test:cave', x: 1, y: 1 } } }],
    maps: { cave: { rows: ['#####', '#...#', '#####'] } },
  });
  const cave = project.maps.get(CAVE);
  if (cave === undefined) throw new Error('no cave');
  cave.meta.instancePolicy = 'byChar';
  const world = createWorld({ project, seed: 1 });
  const requests: InstanceRequest[] = [];
  world.instances.registerPolicy('byChar', (r) => {
    requests.push(r);
    return r.character === null ? 'shared' : `c-${r.character.replace(':', '')}`;
  });
  const created: string[] = [];
  const released: string[] = [];
  world.instances.onCreated((i) => created.push(i.key));
  world.instances.onReleased((i) => released.push(i.key));
  const town = world.instance(START_MAP);
  if (town === undefined) throw new Error('no town');
  const spawn = (characterId: string, x: number): EntityId => {
    const id = spawnCharacter(town, {
      name: characterId,
      characterId,
      spriteId: 'test:hero',
      speedMs: 200,
      near: { x, y: 0, floor: 0 },
    });
    if (id === null) throw new Error('no room');
    return id;
  };
  const walkIn = (e: EntityId): void => {
    town.queueIntent({ entity: e, seq: 0, name: 'core:step', data: { dir: 'east' } });
    for (let i = 0; i < 6 && world.instanceOf(e) === town; i++) world.step();
  };
  return { world, town, spawn, walkIn, requests, created, released };
}

describe('instance policies', () => {
  it('finds the instance of an entity without going through them all', () => {
    const t = setup();
    const a = t.spawn('char:1', 2);
    const here = t.world.instances.create(CAVE, 'far');
    const item = here.entities.create();
    const list = vi.spyOn(t.world.instances, 'list');
    expect(t.world.instanceOf(a)).toBe(t.town);
    expect(t.world.instanceOf(item)).toBe(here);
    expect(list).not.toHaveBeenCalled();
    // Moved to another store, destroyed, and gone with its instance.
    const moved = here.entities.extract(item);
    expect(t.world.instanceOf(item)).toBeUndefined();
    t.town.entities.adopt(item, moved);
    expect(t.world.instanceOf(item)).toBe(t.town);
    t.town.entities.destroy(item);
    expect(t.world.instanceOf(item)).toBeUndefined();
    const left = here.entities.create();
    t.world.instances.release(CAVE, 'far');
    expect(t.world.instanceOf(left)).toBeUndefined();
  });

  it('a portal asks the target map policy for the instance key', () => {
    const t = setup();
    const a = t.spawn('char:1', 2);
    t.walkIn(a);
    expect(t.world.instanceOf(a)?.key).toBe('test:cave#c-char1');
    expect(t.requests).toEqual([{ map: CAVE, entity: a, character: 'char:1', from: 'shared', reason: 'portal' }]);
    expect(t.created).toEqual(['test:cave#c-char1']);
    const b = t.spawn('char:2', 2);
    t.walkIn(b);
    expect(t.world.instanceOf(b)?.key).toBe('test:cave#c-char2');
    expect(t.world.instanceOf(b)?.entities.get(b, Position)).toMatchObject({ x: 1, y: 1 });
  });

  it('a transfer within one map keeps the entity in its instance', () => {
    const t = setup();
    const a = t.spawn('char:1', 2);
    t.walkIn(a);
    const mine = t.world.instanceOf(a);
    mine?.requestTransfer(a, { map: CAVE, x: 3, y: 1, floor: 0 });
    t.world.step();
    expect(t.world.instanceOf(a)).toBe(mine);
    expect(mine?.entities.get(a, Position)).toMatchObject({ x: 3, y: 1 });
  });

  it('a key that is not valid, or a policy nobody registered, gives the shared instance', () => {
    const t = setup();
    t.world.instances.registerPolicy('bad', () => 'a#b');
    const cave = t.world.project.maps.get(CAVE);
    if (cave === undefined) throw new Error('no cave');
    cave.meta.instancePolicy = 'bad';
    expect(
      t.world.instances.resolve({ map: CAVE, entity: null, character: null, from: null, reason: 'login' })?.key,
    ).toBe('test:cave#shared');
    cave.meta.instancePolicy = 'gone';
    expect(
      t.world.instances.resolve({ map: CAVE, entity: null, character: null, from: null, reason: 'login' })?.key,
    ).toBe('test:cave#shared');
    expect(() => t.world.instances.registerPolicy('shared', () => 'x')).toThrow(/already registered/);
  });

  it('release removes an instance without players, with what is left in it', () => {
    const t = setup();
    const a = t.spawn('char:1', 2);
    t.walkIn(a);
    const mine = t.world.instanceOf(a);
    if (mine === undefined) throw new Error('not moved');
    const rock = mine.entities.create();
    mine.entities.set(rock, Position, { x: 2, y: 1, floor: 0, facing: 'south' });
    expect(t.world.instances.release(CAVE, 'c-char1')).toBe(false);
    mine.requestTransfer(a, { map: START_MAP, x: 1, y: 0, floor: 0 });
    t.world.step();
    expect(t.world.instances.release(CAVE, 'shared')).toBe(false);
    expect(t.world.instances.release(CAVE, 'c-char1')).toBe(true);
    expect(t.released).toEqual(['test:cave#c-char1']);
    expect(mine.entities.exists(rock)).toBe(false);
    expect(t.world.instance(CAVE, 'c-char1')).toBeUndefined();
  });
});
