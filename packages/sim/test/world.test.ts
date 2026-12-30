import { type EntityId, type MapId, setTile } from '@flagstone-engine/schema';
import { describe, expect, it } from 'vitest';
import {
  Blocker,
  createWorld,
  FloorChangedEvent,
  findPath,
  lineBetween,
  Movement,
  PATH_BUDGET,
  Position,
  spawnCharacter,
  TriggerEnteredEvent,
} from '../src/index.ts';
import { type AsciiProjectOptions, asciiGame, START_MAP } from './fixture.ts';

/** Ground floor with stairs up at (2,1); upper floor is a small room with stairs down at (2,1). */
const GROUND = ['#######', '#.....#', '#.....#', '#.....#', '#######'];
const UPPER = ['       ', ' ...   ', ' ...   ', '       ', '       '];
const STAIRS = [
  { id: 'up', type: 'stairs', x: 2, y: 1, props: { to: { floor: 1 } } },
  { id: 'down', type: 'stairs', x: 2, y: 2, floor: 1, props: { to: { floor: 0, x: 2, y: 2 } } },
];

function setup(rows: readonly string[], options: AsciiProjectOptions = {}) {
  const project = asciiGame(rows, options);
  const world = createWorld({ project, seed: 1 });
  const instance = world.instance(START_MAP);
  if (instance === undefined) throw new Error('no instance');
  const spawn = (x: number, y: number, floor = 0): EntityId => {
    const id = spawnCharacter(instance, {
      name: 'e',
      characterId: 'c',
      spriteId: 'test:hero',
      speedMs: 200,
      near: { x, y, floor },
    });
    if (id === null) throw new Error('no room');
    return id;
  };
  let seq = 0;
  const send = (entity: EntityId, name: string, data: unknown) => {
    const s = ++seq;
    instance.queueIntent({ entity, seq: s, name, data });
    const result = world.step();
    return result.instances.find((r) => r.instance === instance)?.outcomes.find((o) => o.seq === s)?.result;
  };
  const run = (ticks: number) => {
    const events: { name: string; data: unknown }[] = [];
    for (let i = 0; i < ticks; i++)
      for (const r of world.step().instances) for (const e of r.events) events.push({ name: e.name, data: e.data });
    return events;
  };
  const pos = (id: EntityId) => {
    const p = instance.entities.get(id, Position);
    return p === undefined ? undefined : { x: p.x, y: p.y, floor: p.floor };
  };
  return { project, world, instance, spawn, send, run, pos };
}

describe('tile grid', () => {
  it('treats empty cells as blocked, keeps floors apart and reads moveCost', () => {
    const t = setup(['#~.', '= .'], { floors: { 1: ['  .', '   '] } });
    const g = t.instance.grid;
    expect([g.blocksMove(0, 0), g.blocksSight(0, 0)]).toEqual([true, true]);
    expect([g.blocksMove(0, 1), g.blocksSight(0, 1)]).toEqual([true, false]);
    expect([g.blocksMove(1, 1), g.isEmpty(1, 1), g.blocksSight(1, 1)]).toEqual([true, true, false]);
    expect(g.moveCost(1, 0)).toBe(2);
    expect(g.moveCost(2, 0)).toBe(1);
    expect([g.blocksMove(2, 0, 1), g.blocksMove(1, 0, 1), g.blocksMove(2, 0, 5)]).toEqual([false, true, true]);
  });

  it('applies tile overrides to one instance only', () => {
    const t = setup(['#....#']);
    t.instance.setTile(2, 0, 0, 'ground', 2);
    expect(t.instance.grid.blocksMove(2, 0)).toBe(true);
    expect(t.instance.tileOverrides()).toEqual([{ x: 2, y: 0, floor: 0, layer: 'ground', tile: 2 }]);
    t.instance.setTile(2, 0, 0, 'ground', 1);
    expect(t.instance.grid.blocksMove(2, 0)).toBe(false);
    expect(t.instance.tileOverrides()).toEqual([]);
    expect(t.run(0)).toEqual([]);
  });
});

describe('live tile changes', () => {
  it('shows template changes, keeps overrides and moves walkers off new walls', () => {
    const t = setup(['#.....#', '#.....#']);
    const e = t.spawn(3, 1);
    const map = t.project.maps.get(START_MAP);
    if (map === undefined) throw new Error('no map');
    t.instance.setTile(4, 1, 0, 'ground', 2);
    setTile(map, 0, 'ground', 3, 1, 2);
    setTile(map, 0, 'ground', 4, 1, 1);
    t.instance.templateChanged([
      { x: 3, y: 1, floor: 0, layer: 'ground' },
      { x: 4, y: 1, floor: 0, layer: 'ground' },
    ]);
    expect(t.instance.grid.blocksMove(3, 1)).toBe(true);
    // The instance's own wall at (4,1) stays.
    expect(t.instance.tileAt(4, 1, 0, 'ground')).toBe(2);
    expect(t.pos(e)).toEqual({ x: 3, y: 0, floor: 0 });
    const events = t.run(1).filter((x) => x.name === 'core:tileChanged');
    // The override at (4,1) first, then the template change at (3,1); none for the overridden cell.
    expect(events.map((x) => x.data)).toEqual([
      { x: 4, y: 1, floor: 0, layer: 'ground', tile: 2 },
      { x: 3, y: 1, floor: 0, layer: 'ground', tile: 2 },
    ]);
  });

  it('moves a walker off a tile that an override blocks', () => {
    const t = setup(['#.....#']);
    const e = t.spawn(2, 0);
    t.instance.setTile(2, 0, 0, 'ground', 2);
    expect(t.pos(e)).toEqual({ x: 3, y: 0, floor: 0 });
  });
});

describe('line of sight', () => {
  it('is symmetric and excludes both ends', () => {
    const a = { x: 0, y: 0 };
    const b = { x: 5, y: 2 };
    expect(lineBetween(a, b)).toEqual([...lineBetween(b, a)].reverse().reverse());
    expect(new Set(lineBetween(a, b).map((p) => `${p.x},${p.y}`))).toEqual(
      new Set(lineBetween(b, a).map((p) => `${p.x},${p.y}`)),
    );
    expect(lineBetween(a, { x: 1, y: 1 })).toEqual([]);
    expect(lineBetween(a, { x: 3, y: 0 })).toEqual([
      { x: 1, y: 0 },
      { x: 2, y: 0 },
    ]);
  });

  it('is blocked by walls and sight-blocking entities, not by windows', () => {
    const t = setup(['.......', '...#...', '...=...']);
    expect(t.instance.canSee({ x: 0, y: 1, floor: 0 }, { x: 6, y: 1 })).toBe(false);
    expect(t.instance.canSee({ x: 0, y: 2, floor: 0 }, { x: 6, y: 2 })).toBe(true);
    expect(t.instance.canSee({ x: 0, y: 0, floor: 0 }, { x: 6, y: 0 })).toBe(true);
    const pillar = t.spawn(3, 0);
    t.instance.entities.set(pillar, Blocker, { movement: true, sight: true });
    expect(t.instance.canSee({ x: 0, y: 0, floor: 0 }, { x: 6, y: 0 })).toBe(false);
  });
});

describe('pathfinding', () => {
  const open = (rows: string[]) => ({
    width: rows[0]?.length ?? 0,
    height: rows.length,
    allowDiagonal: false,
    isBlocked: (x: number, y: number) => rows[y]?.[x] === '#',
  });

  it('prefers cheaper tiles when moveCost makes the straight way slow', () => {
    const rows = ['.....', '.~~~.', '.....'];
    const path = findPath(
      { x: 0, y: 1, floor: 0 },
      { x: 4, y: 1, floor: 0 },
      {
        ...open(rows),
        cost: (x, y) => (rows[y]?.[x] === '~' ? 5 : 1),
      },
    );
    expect(path?.some((p) => p.y !== 1 && p.x > 0 && p.x < 4)).toBe(true);
  });

  it('crosses floors through stairs and lists the stairs tile, not its target', () => {
    const t = setup(GROUND, { floors: { 1: UPPER }, entities: STAIRS });
    const path = findPath(
      { x: 4, y: 3, floor: 0 },
      { x: 3, y: 1, floor: 1 },
      {
        width: 7,
        height: 5,
        allowDiagonal: false,
        isBlocked: (x, y, f) => t.instance.grid.blocksMove(x, y, f),
        link: (x, y, f) => t.instance.stairsTarget(x, y, f),
      },
    );
    expect(path?.at(-1)).toEqual({ x: 3, y: 1, floor: 1 });
    expect(path).toContainEqual({ x: 2, y: 1, floor: 0 });
    // After the stairs, the walk continues on floor 1 from (2, 1).
    const i = path?.findIndex((p) => p.x === 2 && p.y === 1 && p.floor === 0) ?? -1;
    expect(path?.[i + 1]).toEqual({ x: 3, y: 1, floor: 1 });
  });

  it('gives up past the search budget', () => {
    const rows = Array.from({ length: 200 }, () => '.'.repeat(200));
    const opts = open(rows);
    expect(findPath({ x: 0, y: 0, floor: 0 }, { x: 199, y: 199, floor: 0 }, { ...opts, maxNodes: 100 })).toBeNull();
    expect(findPath({ x: 0, y: 0, floor: 0 }, { x: 199, y: 199, floor: 0 }, opts)).toHaveLength(398);
    expect(PATH_BUDGET).toBeGreaterThan(1000);
  });
});

describe('floors, stairs, portals and triggers', () => {
  it('stairs move a walker to the other floor when a step ends on them', () => {
    const t = setup(GROUND, { floors: { 1: UPPER }, entities: STAIRS });
    const a = t.spawn(3, 1);
    expect(t.send(a, 'core:step', { dir: 'west' })).toEqual({ ok: true });
    const events = t.run(4);
    expect(t.pos(a)).toEqual({ x: 2, y: 1, floor: 1 });
    expect(events).toContainEqual({ name: FloorChangedEvent.name, data: { entity: a, from: 0, floor: 1, x: 2, y: 1 } });
  });

  it('core:moveTo walks to another floor through the stairs', () => {
    const t = setup(GROUND, { floors: { 1: UPPER }, entities: STAIRS });
    const a = t.spawn(5, 3);
    expect(t.send(a, 'core:moveTo', { x: 3, y: 2, floor: 1 })).toEqual({ ok: true });
    t.run(60);
    expect(t.pos(a)).toEqual({ x: 3, y: 2, floor: 1 });
    expect(t.send(a, 'core:moveTo', { x: 5, y: 3, floor: 0 })).toEqual({ ok: true });
    t.run(60);
    expect(t.pos(a)).toEqual({ x: 5, y: 3, floor: 0 });
    expect(t.send(a, 'core:moveTo', { x: 1, y: 1, floor: 7 })).toEqual({ ok: false, code: 'bad_floor' });
    expect(t.send(a, 'core:moveTo', { x: 5, y: 1, floor: 1 })).toEqual({ ok: false, code: 'blocked' });
  });

  it('a step onto mud takes twice as long', () => {
    const t = setup(['#...~.#']);
    const a = t.spawn(3, 0);
    t.send(a, 'core:step', { dir: 'east' });
    expect(t.instance.entities.get(a, Movement)?.step?.ticks).toBe(8);
  });

  it('a portal moves the walker to the other map after the tick', () => {
    const t = setup(['#....#'], {
      entities: [{ id: 'door', type: 'portal', x: 3, y: 0, props: { to: { map: 'test:cave', x: 1, y: 1 } } }],
      maps: { cave: { rows: ['####', '#..#', '####'] } },
    });
    const a = t.spawn(2, 0);
    t.send(a, 'core:step', { dir: 'east' });
    let transfer: { entity: number; from: string; to: string } | undefined;
    for (let i = 0; i < 6 && transfer === undefined; i++) {
      const r = t.world.step();
      const tr = r.transfers[0];
      if (tr !== undefined) transfer = { entity: tr.entity, from: tr.from.key, to: tr.to.key };
    }
    expect(transfer).toEqual({ entity: a, from: 'test:map#shared', to: 'test:cave#shared' });
    const cave = t.world.instance('test:cave' as MapId);
    expect(t.instance.entities.exists(a)).toBe(false);
    expect(cave?.entities.get(a, Position)).toMatchObject({ x: 1, y: 1, floor: 0 });
    expect(cave?.entities.get(a, Movement)).toMatchObject({ path: [], step: null });
  });

  it('re-planning around an entity never routes a walker into a portal its path avoided (flagstone-engine#7)', () => {
    // The only way around the blocker at (3,1) is the portal at (3,2).
    const t = setup(['#######', '#.....#', '#.....#', '#######'], {
      entities: [{ id: 'door', type: 'portal', x: 3, y: 2, props: { to: { map: 'test:cave', x: 1, y: 1 } } }],
      maps: { cave: { rows: ['####', '#..#', '####'] } },
    });
    const a = t.spawn(1, 1);
    t.spawn(3, 1);
    expect(t.send(a, 'core:moveTo', { x: 5, y: 1 })).toEqual({ ok: true });
    const events = t.run(60);
    expect(t.world.instanceOf(a)?.mapId).toBe(START_MAP);
    expect(t.pos(a)).toEqual({ x: 2, y: 1, floor: 0 });
    expect(events).toContainEqual({ name: 'core:moveBlocked', data: { entity: a, x: 3, y: 1, reason: 'occupied' } });
  });

  it('re-planning around an entity still reaches a portal that is the goal', () => {
    const t = setup(['#######', '#.....#', '#.....#', '#######'], {
      entities: [{ id: 'door', type: 'portal', x: 5, y: 1, props: { to: { map: 'test:cave', x: 1, y: 1 } } }],
      maps: { cave: { rows: ['####', '#..#', '####'] } },
    });
    const a = t.spawn(1, 1);
    t.spawn(3, 1);
    expect(t.send(a, 'core:moveTo', { x: 5, y: 1 })).toEqual({ ok: true });
    t.run(60);
    expect(t.world.instanceOf(a)?.mapId).toBe('test:cave');
  });

  it('an arrival on a taken tile is put beside it, not on a portal or trigger there (flagstone-engine#18)', () => {
    // A transfer to (3,2): taken. North of it is a portal, east a trigger; the first plain tile is south.
    const t = setup(['#######', '#.....#', '#.....#', '#.....#', '#######'], {
      entities: [
        { id: 'door', type: 'portal', x: 3, y: 1, props: { to: { map: 'test:cave', x: 1, y: 1 } } },
        { id: 'bell', type: 'trigger', x: 4, y: 2, props: {} },
      ],
      maps: { cave: { rows: ['####', '#..#', '####'] } },
    });
    t.spawn(3, 2);
    expect(t.instance.findFreeTile({ x: 3, y: 2, floor: 0 })).toEqual({ x: 3, y: 3, floor: 0 });
    // The asked-for tile itself is used when free, whatever is on it.
    expect(t.instance.findFreeTile({ x: 3, y: 1, floor: 0 })).toEqual({ x: 3, y: 1, floor: 0 });
  });

  it('an arrival still lands on a portal tile when no other tile is free', () => {
    const t = setup(['#...#'], {
      entities: [{ id: 'door', type: 'portal', x: 3, y: 0, props: { to: { map: 'test:cave', x: 1, y: 1 } } }],
      maps: { cave: { rows: ['####', '#..#', '####'] } },
    });
    t.spawn(1, 0);
    t.spawn(2, 0);
    expect(t.instance.findFreeTile({ x: 2, y: 0, floor: 0 })).toEqual({ x: 3, y: 0, floor: 0 });
  });

  it('a trigger emits an event when a step ends on it', () => {
    const t = setup(['#....#'], {
      entities: [{ id: 'bell', type: 'trigger', x: 3, y: 0, props: { onEnter: 'test:ring' } }],
    });
    const a = t.spawn(2, 0);
    t.send(a, 'core:step', { dir: 'east' });
    expect(t.run(5)).toContainEqual({
      name: TriggerEnteredEvent.name,
      data: { entity: a, trigger: 'bell', onEnter: 'test:ring' },
    });
  });

  it('the spatial index answers by tile and area, and follows moves', () => {
    const t = setup(['#.......#']);
    const a = t.spawn(1, 0);
    const b = t.spawn(5, 0);
    expect(t.instance.index.at(1, 0, 0)).toEqual([a]);
    expect(t.instance.index.inArea(0, 0, 0, 4, 0)).toEqual([a]);
    t.send(a, 'core:step', { dir: 'east' });
    expect(t.instance.index.at(2, 0, 0)).toEqual([a]); // reserved
    t.run(4);
    expect(t.instance.index.at(1, 0, 0)).toEqual([]);
    expect(t.instance.index.inArea(0, 0, 0, 8, 0)).toEqual([a, b]);
    t.instance.entities.destroy(b);
    expect(t.instance.index.at(5, 0, 0)).toEqual([]);
  });
});
