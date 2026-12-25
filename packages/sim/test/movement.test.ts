import type { EntityId } from '@flagstone-engine/schema';
import { describe, expect, it } from 'vitest';
import {
  createWorld,
  type IntentResult,
  MoveBlockedEvent,
  MovedEvent,
  Movement,
  Position,
  spawnCharacter,
  type World,
} from '../src/index.ts';
import { asciiGame, ROOM, START_MAP } from './fixture.ts';

function setup(rows: readonly string[] = ROOM, options: { allowDiagonal?: boolean; seed?: number } = {}) {
  const { seed = 1, ...rest } = options;
  const game = asciiGame(rows, rest);
  const world = createWorld({ project: game, seed });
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

describe("walkers in each other's way (decision 0075)", () => {
  // A wall at x=4 with one door at (4,2).
  const DOOR = ['#########', '#...#...#', '#.......#', '#...#...#', '#########'];

  it('two walkers meeting head-on in a one-tile door both get through', () => {
    const t = setup(DOOR);
    const east = t.spawn(2, 2);
    const west = t.spawn(6, 2);
    const blocked: unknown[] = [];
    t.world.onEvent(MoveBlockedEvent, (_i, e) => blocked.push(e));
    expect(t.send(east, 'core:moveTo', { x: 7, y: 2 })).toEqual({ ok: true });
    expect(t.send(west, 'core:moveTo', { x: 1, y: 2 })).toEqual({ ok: true });
    t.run(120);
    expect({ east: t.pos(east), west: t.pos(west) }).toEqual({ east: { x: 7, y: 2 }, west: { x: 1, y: 2 } });
    expect(blocked).toEqual([]);
  });

  it('a walker follows another through a corridor without stopping', () => {
    const t = setup(['#########', '#.......#', '#########']);
    const follower = t.spawn(1, 1);
    const leader = t.spawn(2, 1);
    const blocked: unknown[] = [];
    t.world.onEvent(MoveBlockedEvent, (_i, e) => blocked.push(e));
    // The follower (lower ID) moves first each tick: it waits for the leader's tile instead of giving up.
    const walk = (id: EntityId, xs: number[]) => {
      const mov = t.instance.entities.get(id, Movement);
      if (mov === undefined) throw new Error('no movement');
      t.instance.entities.set(id, Movement, { ...mov, path: xs.map((x) => ({ x, y: 1, floor: 0 })) });
    };
    walk(leader, [3, 4, 5, 6, 7]);
    walk(follower, [2, 3, 4, 5, 6]);
    t.run(80);
    expect({ follower: t.pos(follower), leader: t.pos(leader) }).toEqual({
      follower: { x: 6, y: 1 },
      leader: { x: 7, y: 1 },
    });
    expect(blocked).toEqual([]);
  });

  it('a re-plan around a walker standing in the only door searches near the walk, not the whole map', () => {
    // 120x120, split by a wall at x=60 with one door at (60,60).
    const rows = Array.from({ length: 120 }, (_, y) =>
      Array.from({ length: 120 }, (_, x) =>
        x === 0 || y === 0 || x === 119 || y === 119 || (x === 60 && y !== 60) ? '#' : '.',
      ).join(''),
    );
    const t = setup(rows);
    t.spawn(60, 60); // stands in the door
    const walker = t.spawn(57, 60);
    const blocked: unknown[] = [];
    t.world.onEvent(MoveBlockedEvent, (_i, e) => blocked.push(e));
    expect(t.send(walker, 'core:moveTo', { x: 63, y: 60 })).toEqual({ ok: true });
    let calls = 0;
    const isFree = t.instance.isFree.bind(t.instance);
    t.instance.isFree = (...args: Parameters<typeof isFree>) => {
      calls++;
      return isFree(...args);
    };
    t.run(20);
    expect(blocked).toHaveLength(1);
    // A whole-map search expands 10 000 tiles (40 000 checks); the detour budget is 64 + 8 per tile of the path.
    expect(calls).toBeLessThan(1000);
  });

  /** 100x100 with walls every 20 columns and gaps at the top and bottom in turn: 466 tiles from (2,50) to (97,50). */
  const ZIGZAG = Array.from({ length: 100 }, (_, y) =>
    Array.from({ length: 100 }, (_, x) => {
      const edge = x === 0 || y === 0 || x === 99 || y === 99;
      const wall = x % 20 === 0 && (x % 40 === 0 ? y > 3 : y < 96);
      return edge || wall ? '#' : '.';
    }).join(''),
  );

  it('a long walk through walls goes round everyone who stands in its way (decision 0077)', () => {
    const t = setup(ZIGZAG);
    const a = t.spawn(2, 50);
    const blocked: unknown[] = [];
    t.world.onEvent(MoveBlockedEvent, (_i, e) => blocked.push(e));
    expect(t.send(a, 'core:moveTo', { x: 97, y: 50 })).toEqual({ ok: true });
    const path = t.instance.entities.get(a, Movement)?.path ?? [];
    expect(path.length).toBeGreaterThan(400);
    // Alone, in a row of three, and close to a corner.
    for (const i of [3, 60, 150, 151, 152, 300, 440]) {
      const p = path[i];
      if (p === undefined) throw new Error('short path');
      t.spawn(p.x, p.y);
    }
    t.run(4 * (path.length + 40));
    expect(t.pos(a)).toEqual({ x: 97, y: 50 });
    expect(blocked).toEqual([]);
  });

  it('a walk over open ground with uneven move costs goes round a walker on its first tile (decision 0077)', () => {
    // From Cinderwatch: one row of mud makes the search for a new way to the goal outgrow its budget.
    const t = setup(Array.from({ length: 26 }, (_, y) => (y === 1 ? '~' : '.').repeat(26)));
    const a = t.spawn(24, 24);
    t.spawn(24, 23);
    expect(t.send(a, 'core:moveTo', { x: 0, y: 0 })).toEqual({ ok: true });
    t.run(4 * 60);
    expect(t.pos(a)).toEqual({ x: 0, y: 0 });
  });

  it('still stops at a taken door that is the only way on, after two bounded searches', () => {
    const rows = ZIGZAG.map((row, y) => (y === 2 || y === 3 ? `${row.slice(0, 40)}#${row.slice(41)}` : row));
    const t = setup(rows); // one tile, (40,1), is left of the first gap at the top
    const a = t.spawn(38, 1);
    t.spawn(40, 1);
    const blocked: unknown[] = [];
    t.world.onEvent(MoveBlockedEvent, (_i, e) => blocked.push(e));
    let calls = 0;
    const isFree = t.instance.isFree.bind(t.instance);
    t.instance.isFree = (...args: Parameters<typeof isFree>) => {
      calls++;
      return isFree(...args);
    };
    expect(t.send(a, 'core:moveTo', { x: 45, y: 1 })).toEqual({ ok: true });
    t.run(20);
    expect(blocked).toHaveLength(1);
    expect(t.pos(a)).toEqual({ x: 39, y: 1 });
    expect(calls).toBeLessThan(1500);
  });

  it.each([1, 2, 3])('nobody in a crowd stands still for good without a word (decision 0087, seed %i)', (seed) => {
    const rows = ['#'.repeat(20), ...Array.from({ length: 5 }, () => `#${'.'.repeat(18)}#`), '#'.repeat(20)];
    const t = setup(rows, { seed });
    const { rng } = t.world;
    const spot = () => ({ x: rng.int(1, 18), y: rng.int(1, 5), floor: 0 });
    const walkers = Array.from({ length: 40 }, () => {
      const { x, y } = spot();
      return t.spawn(x, y);
    });
    // The last tick each walker took a step, heard that it is blocked, or got a new goal.
    const heard = new Map<number, number>();
    const mark = ({ entity }: { entity: number }): void => {
      heard.set(entity, t.world.tick);
    };
    t.instance.events.on(MovedEvent, mark);
    t.instance.events.on(MoveBlockedEvent, mark);
    let longest = 0;
    for (let i = 0; i < 1200; i++) {
      for (const entity of walkers) {
        const mov = t.instance.entities.get(entity, Movement);
        if (mov?.step === null && mov.path.length === 0) {
          mark({ entity });
          t.instance.queueIntent({ entity, seq: 0, name: 'core:moveTo', data: spot() });
        } else longest = Math.max(longest, t.world.tick - (heard.get(entity) ?? 0));
      }
      t.run(1);
    }
    // A wait ends after 10 s (200 ticks); a wait for a walker it made way for, 2 s, can come on top.
    expect(longest).toBeLessThan(300);
  });
});
