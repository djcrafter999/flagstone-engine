import type { EntityId, MapId } from '@flagstone-engine/schema';
import { z } from 'zod';
import {
  Blocker,
  type Direction,
  DirectionSchema,
  type FloorPoint,
  Movement,
  Position,
  Transient,
} from './components.ts';
import { defineEvent } from './events.ts';
import { DIRECTION_OFFSETS } from './grid.ts';
import type { MapInstance } from './instance.ts';
import { defineIntent, OK, reject } from './intents.ts';
import { findPath, PATH_BUDGET, type PathOptions, type PathPoint } from './path.ts';
import { defineSystem } from './systems.ts';
import type { World } from './world.ts';

/** `core:step {dir}`: walk one tile. Rejected with `blocked` (wall or map edge) or `occupied`. */
export const StepIntent = defineIntent({ name: 'core:step', schema: z.strictObject({ dir: DirectionSchema }) });
/** `core:moveTo {x, y, floor}`: the server finds a path and walks it, replacing any earlier path. */
export const MoveToIntent = defineIntent({
  name: 'core:moveTo',
  schema: z.strictObject({ x: z.number().int(), y: z.number().int(), floor: z.number().int().default(0) }),
});
/** `core:stop`: finish the current step, then stop. */
export const StopIntent = defineIntent({ name: 'core:stop', schema: z.strictObject({}) });
/** `core:face {dir}`: turn without moving. */
export const FaceIntent = defineIntent({ name: 'core:face', schema: z.strictObject({ dir: DirectionSchema }) });

/** An entity finished a step onto (x, y). */
export const MovedEvent = defineEvent({
  name: 'core:moved',
  schema: z.strictObject({ entity: z.number(), x: z.number(), y: z.number() }),
  broadcast: false,
});
/** An entity ended a step on stairs and moved to another floor. */
export const FloorChangedEvent = defineEvent({
  name: 'core:floorChanged',
  schema: z.strictObject({ entity: z.number(), from: z.number(), floor: z.number(), x: z.number(), y: z.number() }),
  broadcast: false,
});
/** An entity ended a step on a placed trigger. Scripts (M4) run `onEnter`. */
export const TriggerEnteredEvent = defineEvent({
  name: 'core:triggerEntered',
  schema: z.strictObject({ entity: z.number(), trigger: z.string(), onEnter: z.string().optional() }),
  broadcast: false,
});
/** A queued path could not continue. */
export const MoveBlockedEvent = defineEvent({
  name: 'core:moveBlocked',
  schema: z.strictObject({ entity: z.number(), x: z.number(), y: z.number(), reason: z.string() }),
  broadcast: false,
});

type StartResult = 'ok' | 'blocked' | 'occupied';

function facingFor(dx: number, dy: number): Direction {
  const entry = Object.entries(DIRECTION_OFFSETS).find(([, o]) => o.x === Math.sign(dx) && o.y === Math.sign(dy));
  return entry === undefined ? 'south' : DirectionSchema.parse(entry[0]);
}

/** Starts a step to an adjacent tile if it is free now. The destination is reserved until the step ends. */
function tryStart(instance: MapInstance, id: EntityId, next: FloorPoint, rest: readonly FloorPoint[]): StartResult {
  const pos = instance.entities.get(id, Position);
  const mov = instance.entities.get(id, Movement);
  if (pos === undefined || mov === undefined) return 'blocked';
  const dx = next.x - pos.x;
  const dy = next.y - pos.y;
  if (next.floor !== pos.floor || Math.abs(dx) > 1 || Math.abs(dy) > 1 || (dx === 0 && dy === 0)) return 'blocked';
  const { floor } = pos;
  if (instance.grid.blocksMove(next.x, next.y, floor)) return 'blocked';
  if (dx !== 0 && dy !== 0) {
    if (!instance.allowDiagonal) return 'blocked';
    if (!instance.isFree(pos.x + dx, pos.y, floor, id) || !instance.isFree(pos.x, pos.y + dy, floor, id))
      return 'occupied';
  }
  if (instance.isOccupied(next.x, next.y, floor, id)) return 'occupied';
  waiting.get(instance)?.behind.delete(id);
  const ticks = instance.ticksFor(mov.speedMs * instance.grid.moveCost(next.x, next.y, floor));
  instance.entities.set(id, Position, { ...pos, facing: facingFor(dx, dy) });
  instance.entities.set(id, Movement, {
    ...mov,
    path: [...rest],
    step: { from: { x: pos.x, y: pos.y }, to: { x: next.x, y: next.y }, startTick: instance.tick, ticks },
  });
  return 'ok';
}

/** Path search on an instance for one walker: tiles, entities when `avoidEntities`, stairs links and costs. */
export function pathOn(
  instance: MapInstance,
  id: EntityId,
  from: PathPoint,
  to: PathPoint,
  avoidEntities: boolean,
): PathPoint[] | null {
  return findPath(from, to, {
    width: instance.grid.width,
    height: instance.grid.height,
    allowDiagonal: instance.allowDiagonal,
    isBlocked: avoidEntities
      ? (x, y, floor) => !instance.isFree(x, y, floor, id)
      : (x, y, floor) => instance.grid.blocksMove(x, y, floor),
    cost: (x, y, floor) => instance.grid.moveCost(x, y, floor),
    minCost: instance.grid.minMoveCost,
    link: (x, y, floor) => instance.stairsTarget(x, y, floor),
  });
}

/**
 * Search budget of a re-plan around entities: a detour near the walk, not the
 * whole map. When the only way on is taken (a walker standing in a one-tile
 * door) the search fails after this many tiles instead of `PATH_BUDGET`
 * (decision 0075).
 */
function replanBudget(pathLength: number): number {
  return Math.min(PATH_BUDGET, 64 + 8 * pathLength);
}

const key = (p: { x: number; y: number; floor: number }): string => `${p.x},${p.y},${p.floor}`;

/**
 * The path around entities when the next tile of `path` is taken. It enters
 * no portal that `path` does not enter: a walker whose path was planned
 * around portals (an NPC) stays on its map (decision 0074).
 *
 * It looks for a new way to the goal first, then for the nearest way back
 * onto `path` past the taken tile. The second search keeps a long walk going
 * when walls make a new way to the goal cost more than its budget
 * (decision 0077). Both are bounded by `replanBudget` (decision 0075).
 */
function replan(instance: MapInstance, id: EntityId, from: FloorPoint, path: readonly FloorPoint[]): FloorPoint[] {
  const goal = path[path.length - 1];
  if (goal === undefined) return [];
  const planned = new Map(path.map((p, i) => [key(p), i]));
  const isPortal = (x: number, y: number, floor: number): boolean =>
    instance.featuresAt(x, y, floor).some((f) => f.type === 'portal');
  const options: PathOptions = {
    width: instance.grid.width,
    height: instance.grid.height,
    allowDiagonal: instance.allowDiagonal,
    isBlocked: (x, y, floor) =>
      !instance.isFree(x, y, floor, id) || (isPortal(x, y, floor) && !planned.has(key({ x, y, floor }))),
    cost: (x, y, floor) => instance.grid.moveCost(x, y, floor),
    minCost: instance.grid.minMoveCost,
    link: (x, y, floor) => instance.stairsTarget(x, y, floor),
    maxNodes: replanBudget(path.length),
  };
  const direct = findPath(from, goal, options);
  if (direct !== null) return direct;
  // Every tile of the path counts as an arrival (a link to the goal), so the
  // search ends on the nearest one. `minCost: 0` turns the heuristic off: the
  // distance to the goal says nothing about the way back to the path.
  const back = findPath(from, goal, {
    ...options,
    minCost: 0,
    link: (x, y, floor) => (planned.has(key({ x, y, floor })) ? goal : instance.stairsTarget(x, y, floor)),
  });
  const joined = back?.[back.length - 1];
  if (back === null || joined === undefined) return [];
  return [...back, ...path.slice((planned.get(key(joined)) ?? path.length) + 1)];
}

/** Steps (of the slower of the two) that a walker stays aside for another before it walks on (decision 0087). */
const YIELD_STEPS = 10;
/** How long a walker waits behind others that are moving on before it looks for another way (decision 0087). */
const MAX_WAIT_MS = 10_000;

/** What a walker waits for, and since which tick. */
interface Waits {
  /** Walkers that stepped aside for another (decision 0075): who for, and the tile they left. */
  readonly yields: Map<EntityId, { readonly other: EntityId; readonly tile: string; readonly since: number }>;
  /** Walkers whose next tile is taken by walkers that are moving on: the first tick they waited. */
  readonly behind: Map<EntityId, number>;
}

/** By instance. Not saved; a walker that loses this simply walks on. */
const waiting = new WeakMap<MapInstance, Waits>();

function waitsOf(instance: MapInstance): Waits {
  let waits = waiting.get(instance);
  if (waits === undefined) {
    waits = { yields: new Map(), behind: new Map() };
    waiting.set(instance, waits);
  }
  return waits;
}

/** A new move or a stop: the walker waits for nobody any more. */
function stopWaiting(instance: MapInstance, id: EntityId): void {
  const waits = waiting.get(instance);
  waits?.yields.delete(id);
  waits?.behind.delete(id);
}

/** True while a walker may go on waiting behind others that are moving on; starts counting on the first call. */
function mayWait(instance: MapInstance, id: EntityId): boolean {
  const { behind } = waitsOf(instance);
  const since = behind.get(id) ?? instance.tick;
  behind.set(id, since);
  return instance.tick - since < instance.ticksFor(MAX_WAIT_MS);
}

/**
 * True while a walker that stepped aside still waits for the other to pass the
 * tile it left. The wait is limited: in a crowd the other can be waiting for
 * this walker in turn, and then none of them would ever move (decision 0087).
 */
function stillYielding(instance: MapInstance, id: EntityId): boolean {
  const yields = waiting.get(instance)?.yields;
  const y = yields?.get(id);
  if (y === undefined) return false;
  const m = instance.entities.get(y.other, Movement);
  const floor = instance.entities.get(y.other, Position)?.floor;
  const stepping =
    m?.step != null &&
    floor !== undefined &&
    (key({ ...m.step.to, floor }) === y.tile || key({ ...m.step.from, floor }) === y.tile);
  const slower = Math.max(m?.speedMs ?? 0, instance.entities.get(id, Movement)?.speedMs ?? 0);
  const inTime = instance.tick - y.since < YIELD_STEPS * instance.ticksFor(slower);
  const passing = inTime && m !== undefined && (stepping || m.path.some((p) => key(p) === y.tile));
  if (!passing) yields?.delete(id);
  return passing;
}

/** The walkers that block movement on or into the tile, other than `except`. */
function blockersAt(instance: MapInstance, x: number, y: number, floor: number, except: EntityId): EntityId[] {
  return instance.index
    .at(x, y, floor)
    .filter((e) => e !== except && instance.entities.get(e, Blocker)?.movement === true);
}

/**
 * A tile beside `at` that a walker may step aside to and come back from: free,
 * next to it (not diagonal), not on `keepClear` (the other walker's way), and
 * with no portal, trigger or stairs, so stepping aside does nothing else.
 */
function asideTile(
  instance: MapInstance,
  id: EntityId,
  at: FloorPoint,
  keepClear: ReadonlySet<string>,
): FloorPoint | null {
  for (const dir of ['north', 'east', 'south', 'west'] as const) {
    const o = DIRECTION_OFFSETS[dir];
    const p = { x: at.x + o.x, y: at.y + o.y, floor: at.floor };
    if (!instance.grid.inBounds(p.x, p.y) || keepClear.has(key(p))) continue;
    if (!instance.isFree(p.x, p.y, p.floor, id)) continue;
    if (instance.featuresAt(p.x, p.y, p.floor).length > 0 || instance.stairsTarget(p.x, p.y, p.floor) !== null)
      continue;
    return p;
  }
  return null;
}

/**
 * Two walkers meet head-on: `id`'s next tile holds `other`, an idle walker
 * whose next tile is `id`'s. One of them steps aside onto a free tile off the
 * other's way and comes back once the other has passed; `id` if it can, else
 * `other` (decision 0075). False if neither can.
 */
function giveWay(instance: MapInstance, id: EntityId, pos: FloorPoint, path: readonly FloorPoint[]): boolean {
  const next = path[0];
  if (next === undefined) return false;
  const [other, ...more] = blockersAt(instance, next.x, next.y, next.floor, id);
  if (other === undefined || more.length > 0) return false;
  const otherMov = instance.entities.get(other, Movement);
  const otherPos = instance.entities.get(other, Position);
  const otherNext = otherMov?.path[0];
  if (otherMov === undefined || otherPos === undefined || otherMov.step !== null || otherNext === undefined)
    return false;
  if (otherNext.x !== pos.x || otherNext.y !== pos.y || otherNext.floor !== pos.floor) return false;
  if (otherPos.x !== next.x || otherPos.y !== next.y || otherPos.floor !== next.floor) return false;
  const here = { x: pos.x, y: pos.y, floor: pos.floor };
  const mine = asideTile(instance, id, here, new Set(otherMov.path.map(key)));
  if (mine !== null && tryStart(instance, id, mine, [here, ...path]) === 'ok') {
    waitsOf(instance).yields.set(id, { other, tile: key(here), since: instance.tick });
    return true;
  }
  const theirs = asideTile(instance, other, next, new Set([key(here), ...path.map(key)]));
  if (theirs === null || tryStart(instance, other, theirs, [next, ...otherMov.path]) !== 'ok') return false;
  waitsOf(instance).yields.set(other, { other: id, tile: key(next), since: instance.tick });
  return true;
}

/**
 * True if the tile is taken only by walkers that are moving on: in the middle
 * of a step, or idle with a path and still to take their turn this tick
 * (walkers move in ascending ID order). Such a wait nearly always ends by
 * itself; `mayWait` ends the rest, behind walkers that only make way for each
 * other in a packed alley.
 */
function takenByMovers(instance: MapInstance, id: EntityId, at: FloorPoint, pos: FloorPoint): boolean {
  const there = blockersAt(instance, at.x, at.y, at.floor, id);
  return (
    there.length > 0 &&
    there.every((e) => {
      const m = instance.entities.get(e, Movement);
      if (m === undefined) return false;
      if (m.step !== null) return true;
      const n = m.path[0];
      return e > id && n !== undefined && !(n.x === pos.x && n.y === pos.y && n.floor === pos.floor);
    })
  );
}

/**
 * If idle with a path, starts the next step. If the next tile is taken it
 * waits while the walkers there are moving on, for a limited time; otherwise it re-plans around
 * entities once, and two walkers meeting head-on let one step aside
 * (decision 0075).
 */
function advance(instance: MapInstance, id: EntityId): void {
  const mov = instance.entities.get(id, Movement);
  const pos = instance.entities.get(id, Position);
  if (mov === undefined || pos === undefined || mov.step !== null) return;
  const [next, ...rest] = mov.path;
  if (next === undefined || stillYielding(instance, id)) return;
  let result = tryStart(instance, id, next, rest);
  if (
    result === 'occupied' &&
    next.floor === pos.floor &&
    takenByMovers(instance, id, next, pos) &&
    mayWait(instance, id)
  )
    return;
  if (result === 'occupied') {
    const [first, ...others] = replan(instance, id, pos, mov.path);
    if (first !== undefined) result = tryStart(instance, id, first, others);
  }
  if (result === 'occupied' && giveWay(instance, id, pos, mov.path)) {
    // `id` stepped aside, or the other walker did and `id` waits for its tile.
    return;
  }
  if (result !== 'ok') {
    stopWaiting(instance, id);
    instance.entities.set(id, Movement, { ...mov, path: [] });
    instance.events.emit(MoveBlockedEvent, { entity: id, x: next.x, y: next.y, reason: result });
  }
}

/**
 * What happens when a step ends on a tile (decision 0013 C): stairs move the
 * walker to their target on another floor, a portal asks the world to move
 * it to another map after the tick, and a trigger emits an event.
 */
function arrive(instance: MapInstance, id: EntityId): void {
  const pos = instance.entities.get(id, Position);
  if (pos === undefined) return;
  for (const f of instance.featuresAt(pos.x, pos.y, pos.floor)) {
    if (f.type === 'trigger') {
      const onEnter = f.props.onEnter;
      instance.events.emit(TriggerEnteredEvent, {
        entity: id,
        trigger: f.id,
        ...(typeof onEnter === 'string' ? { onEnter } : {}),
      });
      if (typeof onEnter === 'string' && instance.world.scripts.has(onEnter))
        instance.world.scripts.run(onEnter, instance, { entity: id, trigger: f.id });
    }
  }
  const stairs = instance.stairsTarget(pos.x, pos.y, pos.floor);
  if (stairs !== null) {
    const tile = instance.isFree(stairs.x, stairs.y, stairs.floor, id) ? stairs : instance.findFreeTile(stairs);
    if (tile !== null) {
      instance.entities.set(id, Position, { ...pos, ...tile });
      instance.events.emit(FloorChangedEvent, { entity: id, from: pos.floor, floor: tile.floor, x: tile.x, y: tile.y });
    }
    return;
  }
  for (const f of instance.featuresAt(pos.x, pos.y, pos.floor)) {
    const to = f.type === 'portal' ? f.props.to : undefined;
    if (typeof to !== 'object' || to === null || !('map' in to) || typeof to.map !== 'string') continue;
    const x = 'x' in to && typeof to.x === 'number' ? to.x : 0;
    const y = 'y' in to && typeof to.y === 'number' ? to.y : 0;
    const floor = 'floor' in to && typeof to.floor === 'number' ? to.floor : 0;
    const mov = instance.entities.get(id, Movement);
    if (mov !== undefined && mov.path.length > 0) instance.entities.set(id, Movement, { ...mov, path: [] });
    instance.requestTransfer(id, { map: to.map as MapId, x, y, floor });
    return;
  }
}

/** Registers the core movement intents and the movement system. */
export function registerMovement(world: World): void {
  world.intents.register(StepIntent, (instance, id, { dir }) => {
    stopWaiting(instance, id);
    const pos = instance.entities.get(id, Position);
    const mov = instance.entities.get(id, Movement);
    if (pos === undefined || mov === undefined) return reject('cannot_move');
    const o = DIRECTION_OFFSETS[dir];
    if (o.x !== 0 && o.y !== 0 && !instance.allowDiagonal) return reject('diagonal_not_allowed');
    if (mov.step !== null) {
      // Mid-step: queue this step after the current one; occupancy is checked when it starts.
      const target = { x: mov.step.to.x + o.x, y: mov.step.to.y + o.y, floor: pos.floor };
      if (instance.grid.blocksMove(target.x, target.y, pos.floor)) return reject('blocked');
      instance.entities.set(id, Movement, { ...mov, path: [target] });
      return OK;
    }
    const result = tryStart(instance, id, { x: pos.x + o.x, y: pos.y + o.y, floor: pos.floor }, []);
    return result === 'ok' ? OK : reject(result);
  });

  world.intents.register(MoveToIntent, (instance, id, { x, y, floor }) => {
    stopWaiting(instance, id);
    const pos = instance.entities.get(id, Position);
    const mov = instance.entities.get(id, Movement);
    if (pos === undefined || mov === undefined) return reject('cannot_move');
    if (!instance.grid.hasFloor(floor)) return reject('bad_floor');
    if (!instance.grid.inBounds(x, y)) return reject('out_of_bounds');
    if (instance.grid.blocksMove(x, y, floor)) return reject('blocked');
    // Plan from where the current step ends; if that is stairs, from where they lead.
    const end = mov.step === null ? pos : { ...mov.step.to, floor: pos.floor };
    const origin = mov.step === null ? end : (instance.stairsTarget(end.x, end.y, end.floor) ?? end);
    const path = pathOn(instance, id, origin, { x, y, floor }, false);
    if (path === null) return reject('no_path');
    instance.entities.set(id, Movement, { ...mov, path });
    advance(instance, id);
    return OK;
  });

  world.intents.register(StopIntent, (instance, id) => {
    stopWaiting(instance, id);
    const mov = instance.entities.get(id, Movement);
    if (mov === undefined) return reject('cannot_move');
    if (mov.path.length > 0) instance.entities.set(id, Movement, { ...mov, path: [] });
    return OK;
  });

  world.intents.register(FaceIntent, (instance, id, { dir }) => {
    const pos = instance.entities.get(id, Position);
    if (pos === undefined) return reject('cannot_move');
    if (instance.entities.get(id, Movement)?.step != null) return reject('busy');
    if (pos.facing !== dir) instance.entities.set(id, Position, { ...pos, facing: dir });
    return OK;
  });

  world.registerSystem(
    defineSystem({
      id: 'core:movement',
      run(instance) {
        for (const id of instance.entities.with(Movement, Position)) {
          const mov = instance.entities.get(id, Movement);
          const pos = instance.entities.get(id, Position);
          if (mov === undefined || pos === undefined) continue;
          if (mov.step !== null && instance.tick >= mov.step.startTick + mov.step.ticks) {
            const { to } = mov.step;
            instance.entities.set(id, Position, { ...pos, x: to.x, y: to.y });
            instance.entities.set(id, Movement, { ...mov, step: null });
            instance.events.emit(MovedEvent, { entity: id, x: to.x, y: to.y });
            // Transient entities (projectiles, effects) fly over stairs, portals and triggers.
            if (!instance.entities.has(id, Transient)) arrive(instance, id);
          }
          advance(instance, id);
        }
      },
    }),
  );
}
