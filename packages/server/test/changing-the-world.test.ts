/**
 * The calls that docs/05-modules.md ("Changing the world from a module")
 * describes. Its longer examples are taken from here: change both together.
 */
import type { EntityId, MapId } from '@flagstone-engine/schema';
import {
  Blocker,
  type Direction,
  defineComponent,
  defineIntent,
  defineModule,
  defineSystem,
  type IntentResult,
  type MapInstance,
  MovedEvent,
  Movement,
  OK,
  Position,
  Sprite,
} from '@flagstone-engine/sim';
import { asciiGame, startGame } from '@flagstone-engine/testkit';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { defineServer } from '../src/module-host.ts';
import { SqliteStorage } from '../src/storage/sqlite.ts';

const ROOM = ['########', '#......#', '#......#', '########'];
const FLOOR = 1; // global tile IDs of the test tileset
const WALL = 2;
const BOTH = { tiles: true, entities: true };
const config = (modules: unknown[]) => ({ modules, server: { lingerMs: 0 }, startPosition: { x: 1, y: 1 } });
/** An entity on a tile, as a module makes one. */
const place = (instance: MapInstance, x: number, y: number): EntityId => {
  const id = instance.entities.create();
  instance.entities.set(id, Position, { x, y, floor: 0, facing: 'south' });
  return id;
};

/** A module that keeps its own record of the walls it dug out, one per 32x32 chunk. */
const Dug = z.array(z.strictObject({ x: z.number().int(), y: z.number().int() }));
const DigIntent = defineIntent({
  name: 'dig:dig',
  schema: z.strictObject({ x: z.number().int(), y: z.number().int(), floor: z.number().int() }),
});
const dig = defineServer(defineModule({ id: 'dig', version: '1.0.0', intents: { DigIntent } }), (ctx) => {
  const { world, savedStore } = ctx;
  const dugIn = (key: string) => Dug.parse(savedStore.get(key) ?? []);
  const setAgain = (instance: MapInstance): void => {
    const prefix = `dug:${instance.key}:`;
    for (const key of savedStore.keys(prefix)) {
      const floor = Number(key.slice(prefix.length).split(':')[0]);
      for (const { x, y } of dugIn(key)) instance.setTile(x, y, floor, 'ground', FLOOR);
    }
  };
  for (const instance of world.instances.list()) setAgain(instance); // shared maps are there already
  ctx.onInstanceCreated(setAgain); // private copies come later

  ctx.intent(DigIntent, (instance, _entity, { x, y, floor }) => {
    const key = `dug:${instance.key}:${floor}:${x >> 5},${y >> 5}`;
    savedStore.set(key, [...dugIn(key), { x, y }]);
    instance.setTile(x, y, floor, 'ground', FLOOR);
    return OK;
  });
  return {};
});

describe('tiles', () => {
  it('setTile without persistence.tiles blocks at once, is never saved and is gone after a restart', async () => {
    const world = await startGame(asciiGame(ROOM, { config: config([]) }));
    const ada = await world.bot('ada');
    const instance = world.instance();
    instance?.setTile(2, 1, 0, 'ground', WALL);
    expect(await ada.step('east')).toEqual({ ok: false, code: 'blocked' });
    expect(instance?.tileOverrides()).toEqual([{ x: 2, y: 1, floor: 0, layer: 'ground', tile: WALL }]);
    world.server.save(true);
    expect(world.storage.loadInstance('test:map', 'shared')).toBeUndefined();

    world.restart();
    expect(world.instance()?.tileOverrides()).toEqual([]);
    const again = await world.bot('ada');
    expect(await again.step('east')).toEqual({ ok: true });
    world.close();
  });

  it('moves a walker off a tile that becomes a wall', async () => {
    const world = await startGame(asciiGame(ROOM, { config: config([]) }));
    const ada = await world.bot('ada');
    world.instance()?.setTile(1, 1, 0, 'ground', WALL);
    await world.advance({ ticks: 2 });
    expect(ada.self()).not.toMatchObject({ x: 1, y: 1 });
    world.instance()?.clearTile(1, 1, 0, 'ground');
    expect(world.instance()?.tileAt(1, 1, 0, 'ground')).toBe(FLOOR);
    world.close();
  });

  it('a module that keeps its own record sets its tiles again at start, for players who join', async () => {
    const world = await startGame(asciiGame(ROOM, { config: config([[dig, {}]]), maps: { cave: { rows: ROOM } } }));
    const ada = await world.bot('ada');
    expect(await ada.step('north')).toEqual({ ok: false, code: 'blocked' });
    expect(await ada.intent('dig:dig', { x: 1, y: 0, floor: 0 })).toEqual({ ok: true });
    world.restart();

    // The tile is there before anyone joins, and the map itself was never saved.
    expect(world.instance()?.tileAt(1, 0, 0, 'ground')).toBe(FLOOR);
    expect(world.storage.loadInstance('test:map', 'shared')).toBeUndefined();
    const again = await world.bot('ada');
    const chunk = again.received.find((m) => m.t === 'chunk');
    expect(chunk?.t === 'chunk' ? chunk.layers[0]?.tiles[1] : undefined).toBe(FLOOR);
    expect(await again.step('north')).toEqual({ ok: true });

    // A private copy gets the tiles of its own record when it is made.
    world.storage.kvSet('dig', 'dug:test:cave#mine:0:0,0', [{ x: 3, y: 0 }]);
    const cave = world.server.world.instances.ensure('test:cave' as MapId, 'mine');
    expect(cave?.tileAt(3, 0, 0, 'ground')).toBe(FLOOR);
    expect(world.instance('test:cave')?.tileAt(3, 0, 0, 'ground')).toBe(WALL);
    world.close();
  });
});

describe('entities', () => {
  it('a Blocker without a Sprite closes a tile and is saved with the map', async () => {
    const world = await startGame(asciiGame(ROOM, { config: config([]), persistence: BOTH }));
    const instance = world.instance();
    if (instance === undefined) throw new Error('no map');
    instance.entities.set(place(instance, 2, 1), Blocker, { movement: true, sight: false });
    const ada = await world.bot('ada');
    expect(await ada.step('east')).toEqual({ ok: false, code: 'occupied' });
    expect(instance.tileOverrides()).toEqual([]);
    world.restart();
    const again = await world.bot('ada');
    expect(await again.step('east')).toEqual({ ok: false, code: 'occupied' });
    world.close();
  });

  it('saveNow([]) saves a map entity at once', async () => {
    const Sign = defineComponent({
      id: 'signs:sign',
      schema: z.strictObject({ text: z.string() }),
      version: 1,
      persist: true,
      sync: 'observers',
    });
    const Write = defineIntent({ name: 'signs:write', schema: z.strictObject({ text: z.string() }) });
    const signs = defineServer(
      defineModule({ id: 'signs', version: '1.0.0', components: { Sign }, intents: { Write } }),
      (ctx) => {
        ctx.intent(Write, (instance, _entity, { text }) => {
          instance.entities.set(place(instance, 4, 2), Sign, { text });
          ctx.saveNow([]);
          return OK;
        });
        return {};
      },
    );
    const storage = new SqliteStorage({ path: ':memory:' });
    const spec = asciiGame(ROOM, { config: config([[signs, {}]]), persistence: BOTH });
    const world = await startGame(spec, { storage });
    const ada = await world.bot('ada');
    expect(await ada.intent('signs:write', { text: 'Keep out' })).toEqual({ ok: true });
    // A crash: this server never saves again, and the next one starts from the same storage.
    const next = await startGame(spec, { storage });
    const found = [...(next.instance()?.entities.with(Sign) ?? [])];
    expect(found.map((id) => next.instance()?.entities.get(id, Sign))).toEqual([{ text: 'Keep out' }]);
    storage.close();
  });

  it('a Sprite written on a player reaches the others and is saved', async () => {
    const world = await startGame(asciiGame(ROOM, { config: config([]) }));
    const ada = await world.bot('ada');
    const bob = await world.bot('bob');
    const id = ada.self().id as EntityId;
    const ghost = { spriteId: 'test:hero', animation: 'ghost' };
    world.instance()?.entities.set(id, Sprite, ghost);
    await world.advance({ ticks: 2 });
    expect(bob.see(id)?.components['core:sprite']).toEqual(ghost);
    world.restart();
    const again = await world.bot('ada');
    expect(world.instance()?.entities.get(again.self().id as EntityId, Sprite)).toEqual(ghost);
    world.close();
  });
});

describe('moving entities', () => {
  /** Walks its boulders in one direction, one step after another, and notes every answer. */
  function boulders(dir: Direction) {
    const Boulder = defineComponent({
      id: 'boulders:boulder',
      schema: z.strictObject({ rolling: z.boolean() }),
      version: 1,
      persist: false,
      sync: 'none',
    });
    const answers: IntentResult[] = [];
    const module = defineServer(defineModule({ id: 'boulders', version: '1.0.0', components: { Boulder } }), (ctx) => {
      ctx.system(
        defineSystem({
          id: 'boulders:roll',
          after: ['core:movement'],
          run: (instance) => {
            for (const entity of instance.entities.with(Boulder, Movement)) {
              if (instance.entities.get(entity, Boulder)?.rolling !== true) continue;
              if (instance.entities.get(entity, Movement)?.step !== null) continue;
              const result = ctx.world.intents.handle(instance, {
                entity,
                seq: 0,
                name: 'core:step',
                data: { dir },
              });
              answers.push(result);
              if (!result.ok) instance.entities.set(entity, Boulder, { rolling: false }); // a wall, or someone in the way
            }
          },
        }),
      );
      return {};
    });
    const add = (instance: MapInstance, x: number, y: number): EntityId => {
      const id = place(instance, x, y);
      instance.entities.set(id, Movement, { speedMs: 100, path: [], step: null });
      instance.entities.set(id, Blocker, { movement: true, sight: false });
      instance.entities.set(id, Boulder, { rolling: true });
      return id;
    };
    return { module, add, answers };
  }

  it('core:step through intents.handle starts in the same tick and answers', async () => {
    const { module, add, answers } = boulders('east');
    const world = await startGame(asciiGame(ROOM, { config: config([[module, {}]]) }));
    const instance = world.instance();
    if (instance === undefined) throw new Error('no map');
    const id = add(instance, 4, 2);
    await world.advance({ ticks: 1 });
    expect(instance.entities.get(id, Movement)?.step).toMatchObject({ to: { x: 5, y: 2 }, startTick: instance.tick });
    await world.advance({ seconds: 2 });
    expect(instance.entities.get(id, Position)).toMatchObject({ x: 6, y: 2, facing: 'east' });
    expect(answers).toEqual([{ ok: true }, { ok: true }, { ok: false, code: 'blocked' }]);
    world.close();
  });

  it('of two steps onto one tile the first wins and the other is occupied', async () => {
    const world = await startGame(asciiGame(ROOM, { config: config([]) }));
    const ada = await world.bot('ada');
    const bob = await world.bot('bob');
    world.command('teleport bob 3 1');
    await bob.waitFor(() => bob.self().x === 3);
    const results = await Promise.all([ada.step('east'), bob.step('west')]);
    expect(results).toEqual([{ ok: true }, { ok: false, code: 'occupied' }]);
    world.close();
  });

  it('queueIntent runs in the next tick, for an entity of the module too', async () => {
    const world = await startGame(asciiGame(ROOM, { config: config([]) }));
    const instance = world.instance();
    if (instance === undefined) throw new Error('no map');
    const id = place(instance, 1, 2);
    instance.entities.set(id, Movement, { speedMs: 100, path: [], step: null });
    instance.queueIntent({ entity: id, seq: 0, name: 'core:moveTo', data: { x: 5, y: 2, floor: 0 } });
    expect(instance.entities.get(id, Movement)?.step).toBeNull();
    await world.advance({ seconds: 2 });
    expect(instance.entities.get(id, Position)).toMatchObject({ x: 5, y: 2 });
    world.close();
  });

  it('a step written into Movement moves the entity; the writer does the checks', async () => {
    const slide = defineServer(defineModule({ id: 'slide', version: '1.0.0' }), (ctx) => {
      ctx.system(
        defineSystem({
          id: 'slide:push',
          after: ['core:movement'],
          run: (instance) => {
            for (const id of instance.entities.with(Movement, Position)) {
              const mov = instance.entities.get(id, Movement);
              const pos = instance.entities.get(id, Position);
              if (mov === undefined || pos === undefined || mov.step !== null) continue;
              if (!instance.isFree(pos.x + 1, pos.y, pos.floor, id)) continue;
              instance.entities.set(id, Position, { ...pos, facing: 'east' });
              instance.entities.set(id, Movement, {
                ...mov,
                step: {
                  from: { x: pos.x, y: pos.y },
                  to: { x: pos.x + 1, y: pos.y },
                  startTick: instance.tick,
                  ticks: instance.ticksFor(mov.speedMs),
                },
              });
            }
          },
        }),
      );
      return {};
    });
    const world = await startGame(asciiGame(ROOM, { config: config([[slide, {}]]) }));
    const instance = world.instance();
    if (instance === undefined) throw new Error('no map');
    const id = place(instance, 1, 2);
    instance.entities.set(id, Movement, { speedMs: 100, path: [], step: null });
    await world.advance({ seconds: 3 });
    expect(instance.entities.get(id, Position)).toMatchObject({ x: 6, y: 2, facing: 'east' });
    world.close();
  });

  it('clearing the path in a core:moved listener stops a walk on that tile', async () => {
    const web = defineServer(defineModule({ id: 'web', version: '1.0.0' }), (ctx) => {
      ctx.on(MovedEvent, (instance, { entity, x }) => {
        const mov = instance.entities.get(entity as EntityId, Movement);
        if (x === 3 && mov !== undefined) instance.entities.set(entity as EntityId, Movement, { ...mov, path: [] });
      });
      return {};
    });
    const world = await startGame(asciiGame(ROOM, { config: config([[web, {}]]) }));
    const ada = await world.bot('ada');
    expect(await ada.intent('core:moveTo', { x: 6, y: 1, floor: 0 })).toEqual({ ok: true });
    await world.advance({ seconds: 5 });
    expect(ada.self()).toMatchObject({ x: 3, y: 1 });
    world.close();
  });
});

describe('maps and time', () => {
  it('requestTransfer moves a player to another map, and release closes the copy it leaves', async () => {
    const Go = defineIntent({ name: 'solo:go', schema: z.strictObject({ map: z.string() }) });
    const closed: boolean[] = [];
    const solo = defineServer(
      defineModule({
        id: 'solo',
        version: '1.0.0',
        intents: { Go },
        instancePolicies: { solo: 'A copy per character.' },
      }),
      (ctx) => {
        ctx.instancePolicy('solo', (request) => request.character ?? 'shared');
        ctx.intent(Go, (instance, entity, { map }) => {
          instance.requestTransfer(entity, { map: map as MapId, x: 2, y: 2, floor: 0 });
          return OK;
        });
        ctx.system(
          defineSystem({
            id: 'solo:close',
            run: ({ mapId, instanceKey }) => {
              if (mapId === 'test:cave') closed.push(ctx.world.instances.release(mapId, instanceKey));
            },
          }),
        );
        return {};
      },
    );
    const world = await startGame(
      asciiGame(ROOM, {
        config: config([[solo, {}]]),
        maps: { cave: { rows: ROOM, instancePolicy: 'solo' } },
      }),
    );
    const copies = () =>
      world.server.world.instances
        .list()
        .filter((i) => i.mapId === 'test:cave')
        .map((i) => i.instanceKey);
    const ada = await world.bot('ada');
    await ada.intent('solo:go', { map: 'test:cave' });
    await ada.waitFor(() => ada.mapId() === 'test:cave', { what: 'the cave' });
    expect(ada.self()).toMatchObject({ x: 2, y: 2 });
    await world.advance({ ticks: 3 });
    expect(copies()).toEqual(['char:1', 'shared']);
    expect(closed).not.toContain(true); // a player is inside, and shared maps stay

    await ada.intent('solo:go', { map: 'test:map' });
    await ada.waitFor(() => ada.mapId() === 'test:map', { what: 'the start map' });
    await world.advance({ ticks: 3 });
    expect(copies()).toEqual(['shared']);
    world.close();
  });

  it('a timer kept as the time left goes on after a restart', async () => {
    const rang: number[] = [];
    const bell = defineServer(defineModule({ id: 'bell', version: '1.0.0' }), (ctx) => {
      const { world, savedStore } = ctx;
      const saved = savedStore.get('left');
      let left = typeof saved === 'number' ? saved : 10_000;
      const everyMs = 1000;
      ctx.system(
        defineSystem({
          id: 'bell:count',
          every: world.ticksFor(everyMs),
          run: (instance) => {
            if (instance.mapId !== world.config.startMap || instance.instanceKey !== 'shared' || left <= 0) return;
            left -= everyMs;
            savedStore.set('left', left);
            if (left <= 0) rang.push(world.tick);
          },
        }),
      );
      return {};
    });
    const world = await startGame(asciiGame(ROOM, { config: config([[bell, {}]]) }));
    await world.advance({ seconds: 6 });
    world.restart();
    await world.advance({ seconds: 3 });
    expect(rang).toEqual([]);
    await world.advance({ seconds: 2 });
    expect(rang).toHaveLength(1);
    world.restart();
    await world.advance({ seconds: 12 });
    expect(rang).toHaveLength(1);
    world.close();
  });
});
