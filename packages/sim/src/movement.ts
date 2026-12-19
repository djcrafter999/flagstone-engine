import type { EntityId, MapId } from '@flagstone-engine/schema';
import { z } from 'zod';
import { type Direction, DirectionSchema, type FloorPoint, Movement, Position, Transient } from './components.ts';
import { defineEvent } from './events.ts';
import { DIRECTION_OFFSETS } from './grid.ts';
import type { MapInstance } from './instance.ts';
import { defineIntent, OK, reject } from './intents.ts';
import { findPath, type PathPoint } from './path.ts';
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
 * The path around entities when the next tile of `path` is taken. It enters
 * no portal that `path` does not enter: a walker whose path was planned
 * around portals (an NPC) stays on its map (decision 0074).
 */
function replan(instance: MapInstance, id: EntityId, from: FloorPoint, path: readonly FloorPoint[]): FloorPoint[] {
  const goal = path[path.length - 1];
  if (goal === undefined) return [];
  const planned = new Set(path.map((p) => `${p.x},${p.y},${p.floor}`));
  const isPortal = (x: number, y: number, floor: number): boolean =>
    instance.featuresAt(x, y, floor).some((f) => f.type === 'portal');
  return (
    findPath(from, goal, {
      width: instance.grid.width,
      height: instance.grid.height,
      allowDiagonal: instance.allowDiagonal,
      isBlocked: (x, y, floor) =>
        !instance.isFree(x, y, floor, id) || (isPortal(x, y, floor) && !planned.has(`${x},${y},${floor}`)),
      cost: (x, y, floor) => instance.grid.moveCost(x, y, floor),
      minCost: instance.grid.minMoveCost,
      link: (x, y, floor) => instance.stairsTarget(x, y, floor),
    }) ?? []
  );
}

/** If idle with a path, starts the next step; re-plans around entities once if the next tile is taken. */
function advance(instance: MapInstance, id: EntityId): void {
  const mov = instance.entities.get(id, Movement);
  const pos = instance.entities.get(id, Position);
  if (mov === undefined || pos === undefined || mov.step !== null) return;
  const [next, ...rest] = mov.path;
  if (next === undefined) return;
  let result = tryStart(instance, id, next, rest);
  if (result === 'occupied') {
    const [first, ...others] = replan(instance, id, pos, mov.path);
    if (first !== undefined) result = tryStart(instance, id, first, others);
  }
  if (result !== 'ok') {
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
