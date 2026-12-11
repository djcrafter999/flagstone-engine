import type { EntityId } from '@flagstone-engine/schema';
import { describe, expect, it } from 'vitest';
import { createWorld, type IntentResult, Movement, Position, spawnCharacter, type World } from '../src/index.ts';
import { asciiGame, ROOM, START_MAP } from './fixture.ts';

function setup(rows: readonly string[] = ROOM, options: { allowDiagonal?: boolean } = {}) {
  const game = asciiGame(rows, options);
  const world = createWorld({ project: game, seed: 1 });
  const instance = world.instance(START_MAP);
  if (instance === undefined) throw new Error('no instance');
  let seq = 0;
  const spawn = (x: number, y: number): EntityId => {
    const id = spawnCharacter(instance, {
      name: 'e',
      characterId: 'c',
      spriteId: 'test:hero',
      speedMs: 200,
      near: { x, y, floor: 0 },
    });
    if (id === null) throw new Error('no room');
    return id;
  };
  /** Queues an intent, runs one tick, returns its result. */
  const send = (entity: EntityId, name: string, data: unknown): IntentResult => {
    const s = ++seq;
    instance.queueIntent({ entity, seq: s, name, data });
    const out = world.step().instances[0]?.outcomes.find((o) => o.seq === s);
    if (out === undefined) throw new Error('no outcome');
    return out.result;
  };
  const run = (w: World, ticks: number) => {
    for (let i = 0; i < ticks; i++) w.step();
  };
  const pos = (id: EntityId) => {
    const p = instance.entities.get(id, Position);
    return p === undefined ? undefined : { x: p.x, y: p.y };
  };
  return { world, instance, spawn, send, run: (n: number) => run(world, n), pos };
}

describe('grid-step movement', () => {
  it('steps one tile over speedMs, reserving the destination meanwhile', () => {
    const t = setup();
    const a = t.spawn(1, 1);
    expect(t.send(a, 'core:step', { dir: 'east' })).toEqual({ ok: true });
    // 200 ms at 20 ticks/s = 4 ticks; the step started on tick 1 and ends on tick 5.
    expect(t.pos(a)).toEqual({ x: 1, y: 1 });
    expect(t.instance.isOccupied(2, 1, 0)).toBe(true);
    t.run(3);
    expect(t.pos(a)).toEqual({ x: 1, y: 1 });
    t.run(1);
    expect(t.pos(a)).toEqual({ x: 2, y: 1 });
    expect(t.instance.entities.get(a, Movement)?.step).toBeNull();
  });

  it('rejects walking into a wall or off the map', () => {
    const t = setup();
    const a = t.spawn(1, 1);
    expect(t.send(a, 'core:step', { dir: 'north' })).toEqual({ ok: false, code: 'blocked' });
    expect(t.send(a, 'core:step', { dir: 'west' })).toEqual({ ok: false, code: 'blocked' });
    expect(t.pos(a)).toEqual({ x: 1, y: 1 });
  });

  it('never lets two entities share a tile', () => {
    const t = setup();
    const a = t.spawn(1, 1);
    const b = t.spawn(2, 1);
    expect(t.send(b, 'core:step', { dir: 'west' })).toEqual({ ok: false, code: 'occupied' });
    // Both try to enter (2, 2) in the same tick: the first wins the reservation.
    const c = t.spawn(3, 2);
    t.instance.queueIntent({ entity: b, seq: 100, name: 'core:step', data: { dir: 'south' } });
    t.instance.queueIntent({ entity: c, seq: 101, name: 'core:step', data: { dir: 'west' } });
    const outcomes = t.world.step().instances[0]?.outcomes ?? [];
    expect(outcomes.map((o) => o.result)).toEqual([{ ok: true }, { ok: false, code: 'occupied' }]);
    t.run(10);
    expect(t.pos(a)).toEqual({ x: 1, y: 1 });
    expect(t.pos(b)).toEqual({ x: 2, y: 2 });
    expect(t.pos(c)).toEqual({ x: 3, y: 2 });
  });

  it('rejects diagonal steps unless the game allows them', () => {
    expect(setup().send(setup().spawn(1, 1), 'core:step', { dir: 'southeast' }).ok).toBe(false);
    const t = setup(ROOM, { allowDiagonal: true });
    const a = t.spawn(1, 1);
    expect(t.send(a, 'core:step', { dir: 'southeast' })).toEqual({ ok: true });
    t.run(4);
    expect(t.pos(a)).toEqual({ x: 2, y: 2 });
  });

  it('walks a path to the moveTo target around walls', () => {
    const t = setup();
    const a = t.spawn(3, 2);
    expect(t.send(a, 'core:moveTo', { x: 3, y: 4 })).toEqual({ ok: true });
    t.run(4 * 4);
    expect(t.pos(a)).toEqual({ x: 3, y: 4 });
  });

  it('rejects moveTo targets that are walls, outside the map or unreachable', () => {
    const t = setup(['#####', '#.#.#', '#####']);
    const a = t.spawn(1, 1);
    expect(t.send(a, 'core:moveTo', { x: 2, y: 1 })).toEqual({ ok: false, code: 'blocked' });
    expect(t.send(a, 'core:moveTo', { x: 9, y: 9 })).toEqual({ ok: false, code: 'out_of_bounds' });
    expect(t.send(a, 'core:moveTo', { x: 3, y: 1 })).toEqual({ ok: false, code: 'no_path' });
    expect(t.send(a, 'core:moveTo', { x: 1, y: 1, floor: 1 })).toEqual({ ok: false, code: 'bad_floor' });
  });

  it('re-plans around an entity standing in the path', () => {
    const t = setup(['#######', '#.....#', '#.....#', '#######']);
    const a = t.spawn(1, 1);
    t.spawn(3, 1);
    expect(t.send(a, 'core:moveTo', { x: 5, y: 1 })).toEqual({ ok: true });
    t.run(60);
    expect(t.pos(a)).toEqual({ x: 5, y: 1 });
  });

  it('chains a step sent mid-step without an idle tick', () => {
    const t = setup();
    const a = t.spawn(1, 1);
    t.send(a, 'core:step', { dir: 'east' }); // tick 1, ends on tick 5
    t.run(1);
    expect(t.send(a, 'core:step', { dir: 'east' })).toEqual({ ok: true }); // tick 3
    t.run(2);
    expect(t.pos(a)).toEqual({ x: 2, y: 1 });
    expect(t.instance.entities.get(a, Movement)?.step?.to).toEqual({ x: 3, y: 1 });
    t.run(4);
    expect(t.pos(a)).toEqual({ x: 3, y: 1 });
  });

  it('stops after the current step and turns on core:face', () => {
    const t = setup();
    const a = t.spawn(1, 1);
    t.send(a, 'core:moveTo', { x: 5, y: 1 });
    expect(t.send(a, 'core:stop', {})).toEqual({ ok: true });
    expect(t.send(a, 'core:face', { dir: 'north' })).toEqual({ ok: false, code: 'busy' });
    t.run(5);
    expect(t.pos(a)).toEqual({ x: 2, y: 1 });
    expect(t.send(a, 'core:face', { dir: 'north' })).toEqual({ ok: true });
    expect(t.instance.entities.get(a, Position)?.facing).toBe('north');
  });

  it('rejects unknown intents and bad data without throwing', () => {
    const t = setup();
    const a = t.spawn(1, 1);
    expect(t.send(a, 'nope:fly', {})).toEqual({ ok: false, code: 'unknown_intent' });
    expect(t.send(a, 'core:step', { dir: 'up' })).toEqual({ ok: false, code: 'invalid_data' });
  });
});
