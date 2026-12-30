import type { EntityId, GameConfig, MapId, Project } from '@flagstone-engine/schema';
import { z } from 'zod';
import { ComponentRegistry, Movement, PlayerControlled, Position } from './components.ts';
import { defineEvent, type EventDef } from './events.ts';
import { canonicalJson, hashString } from './hash.ts';
import { type InstanceTickResult, instanceKeyOf, MapInstance, type TransferTarget } from './instance.ts';
import { IntentRegistry } from './intents.ts';
import type { ModuleAccess, ModuleApis } from './module.ts';
import { registerMovement } from './movement.ts';
import { Rng } from './rng.ts';
import { ScriptRegistry } from './scripts.ts';
import { orderSystems, type SystemDef } from './systems.ts';

/** What a world is made from. */
export interface WorldOptions {
  /** A loaded, valid project (`loadProject` + `validateProject`). */
  readonly project: Project;
  /** RNG seed. Same seed and same intents give the same world. */
  readonly seed: number;
}

/** An entity moved from one instance to another during a tick (a portal). */
export interface Transfer {
  readonly entity: EntityId;
  readonly from: MapInstance;
  readonly to: MapInstance;
}

/** What the whole world produced in one tick. */
export interface WorldTickResult {
  readonly tick: number;
  readonly instances: readonly InstanceTickResult[];
  readonly transfers: readonly Transfer[];
}

/** What an instance policy decides on: an entity (or a character logging in) entering a map. */
export interface InstanceRequest {
  /** The map being entered. */
  readonly map: MapId;
  /** The entering entity; null while a character logs in (it is spawned after the policy answers). */
  readonly entity: EntityId | null;
  /** The character (`char:<id>`) when a player enters, else null. */
  readonly character: string | null;
  /** Portal: the instance key the entity comes from. Login: the instance key it was saved in. */
  readonly from: string | null;
  readonly reason: 'portal' | 'login';
}

/**
 * Picks the instance key of a map for an entering entity, or null
 * when there is no room (a portal then fails with `no_instance`; a login
 * goes to the start map). Must be deterministic. `shared` is the core
 * policy; modules add others.
 */
export type InstancePolicy = (request: InstanceRequest) => string | null;

/** Instance keys: letters, digits, `_`, `-`, `.` and `:` (no `#`, which separates map and key). */
export const INSTANCE_KEY = /^[A-Za-z0-9_.:-]{1,64}$/;

/** A portal could not move an entity: no free tile at the target. */
export const TransferFailedEvent = defineEvent({
  name: 'core:transferFailed',
  schema: z.strictObject({ entity: z.number(), map: z.string(), reason: z.string() }),
  broadcast: false,
});

/**
 * The running copies of map templates: every map has a `shared`
 * instance; other instance keys are created on demand (dungeons, housing).
 */
export class InstanceManager {
  private readonly world: World;
  private readonly byKey = new Map<string, MapInstance>();
  private readonly policies = new Map<string, InstancePolicy>([['shared', () => 'shared']]);
  private readonly createdListeners: ((instance: MapInstance) => void)[] = [];
  private readonly releasedListeners: ((instance: MapInstance) => void)[] = [];
  /** The instance each entity is in, kept by the instances' stores. */
  private readonly homes = new Map<EntityId, MapInstance>();
  /** Releases asked for during a tick; done at the start of the next one. */
  private pending: string[] = [];

  constructor(world: World) {
    this.world = world;
  }

  /** Adds an instance policy maps can name in `instancePolicy`. */
  registerPolicy(name: string, policy: InstancePolicy): void {
    if (this.policies.has(name)) throw new Error(`Instance policy '${name}' is already registered.`);
    this.policies.set(name, policy);
  }

  hasPolicy(name: string): boolean {
    return this.policies.has(name);
  }

  /** Runs after an instance is created (not for the shared instances `createWorld` makes). */
  onCreated(listener: (instance: MapInstance) => void): void {
    this.createdListeners.push(listener);
  }

  /** Runs before an instance is released; its entities are still there. */
  onReleased(listener: (instance: MapInstance) => void): void {
    this.releasedListeners.push(listener);
  }

  /**
   * The instance an entering entity goes to, by the map's policy, created
   * if needed. A policy that is not registered (its module was disabled),
   * or that answers a key that is not valid, gives the shared instance.
   * Undefined for an unknown map, or when the policy has no room (null).
   */
  resolve(request: InstanceRequest): MapInstance | undefined {
    const map = this.world.project.maps.get(request.map);
    if (map === undefined) return undefined;
    const policy = this.policies.get(map.meta.instancePolicy);
    const key = policy === undefined ? 'shared' : policy(request);
    if (key === null) return undefined;
    return this.ensure(request.map, INSTANCE_KEY.test(key) ? key : 'shared');
  }

  /** Creates an instance of a map template. Throws if it exists or the map is unknown. */
  create(mapId: MapId, instanceKey = 'shared'): MapInstance {
    const key = instanceKeyOf(mapId, instanceKey);
    if (this.byKey.has(key)) throw new Error(`Instance ${key} already exists.`);
    const map = this.world.project.maps.get(mapId);
    if (map === undefined) throw new Error(`Unknown map '${mapId}'.`);
    const instance: MapInstance = new MapInstance(this.world, map, instanceKey, {
      added: (id) => this.homes.set(id, instance),
      removed: (id) => this.homes.delete(id),
    });
    this.byKey.set(key, instance);
    for (const listener of this.createdListeners) listener(instance);
    return instance;
  }

  get(mapId: MapId, instanceKey = 'shared'): MapInstance | undefined {
    return this.byKey.get(instanceKeyOf(mapId, instanceKey));
  }

  /** The instance, created if needed; undefined for an unknown map. */
  ensure(mapId: MapId, instanceKey = 'shared'): MapInstance | undefined {
    if (!this.world.project.maps.has(mapId)) return undefined;
    return this.get(mapId, instanceKey) ?? this.create(mapId, instanceKey);
  }

  /** Whether a player's character is in the instance. */
  hasPlayers(instance: MapInstance): boolean {
    return instance.entities.ids().some((id) => instance.entities.has(id, PlayerControlled));
  }

  /**
   * Removes an instance with no players in it, with everything else in it
   * (NPCs, ground items). Shared instances stay. Returns false if it
   * cannot be released. Asked during a tick (by a system), the release
   * happens at the start of the next tick, if there are still no players.
   */
  release(mapId: MapId, instanceKey: string): boolean {
    const instance = this.get(mapId, instanceKey);
    if (instance === undefined || instanceKey === 'shared' || this.hasPlayers(instance)) return false;
    if (this.world.stepping) {
      if (!this.pending.includes(instance.key)) this.pending.push(instance.key);
      return true;
    }
    for (const listener of this.releasedListeners) listener(instance);
    for (const id of instance.entities.ids()) instance.entities.destroy(id);
    return this.byKey.delete(instance.key);
  }

  /** Does the releases asked for during the last tick. Called by `World.step`. */
  releasePending(): void {
    const keys = this.pending;
    this.pending = [];
    for (const key of keys) {
      const instance = this.byKey.get(key);
      if (instance !== undefined) this.release(instance.mapId, instance.instanceKey);
    }
  }

  /** The instance an entity is in; as fast with many instances as with one. */
  of(entity: EntityId): MapInstance | undefined {
    return this.homes.get(entity);
  }

  /** All instances, sorted by key. */
  list(): MapInstance[] {
    return [...this.byKey.values()].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  }
}

const NO_MODULES: ModuleAccess = {
  has: () => false,
  use: <K extends keyof ModuleApis>(id: K): ModuleApis[K] => {
    throw new Error(`Module '${String(id)}' is not enabled.`);
  },
};

/**
 * The simulation: map instances, the tick counter and the seeded RNG.
 * Deterministic: no wall clock, no ambient randomness, stable iteration.
 */
export class World {
  readonly project: Project;
  readonly config: GameConfig;
  readonly rng: Rng;
  readonly intents = new IntentRegistry();
  readonly components = new ComponentRegistry();
  readonly instances: InstanceManager;
  readonly scripts: ScriptRegistry = new ScriptRegistry(this);
  /** Enabled modules' public APIs; the server's module host sets this at boot. */
  modules: ModuleAccess = NO_MODULES;
  private currentTick = 0;
  private inStep = false;
  private nextEntityId = 1;
  private readonly systems: SystemDef[] = [];
  private ordered: SystemDef[] | undefined;
  private readonly eventListeners = new Map<string, ((instance: MapInstance, data: unknown) => void)[]>();

  constructor(options: WorldOptions) {
    this.project = options.project;
    this.config = options.project.config;
    this.rng = new Rng(options.seed);
    this.instances = new InstanceManager(this);
  }

  get tick(): number {
    return this.currentTick;
  }

  /** True while `step()` runs (systems, intents, transfers). */
  get stepping(): boolean {
    return this.inStep;
  }

  get tickRate(): number {
    return this.config.tickRate;
  }

  /** Converts milliseconds to ticks, rounding up, at least 1. */
  ticksFor(ms: number): number {
    return Math.max(1, Math.ceil((ms * this.config.tickRate) / 1000));
  }

  allocateEntityId(): EntityId {
    return this.nextEntityId++ as EntityId;
  }

  registerSystem(system: SystemDef): void {
    this.systems.push(system);
    this.ordered = undefined;
  }

  /** Listens to an event in every instance, present and future. */
  onEvent<S extends z.ZodType>(def: EventDef<S>, listener: (instance: MapInstance, data: z.output<S>) => void): void {
    const list = this.eventListeners.get(def.name) ?? [];
    // Called only with data emitted through a def of the same name.
    list.push(listener as (instance: MapInstance, data: unknown) => void);
    this.eventListeners.set(def.name, list);
  }

  /** Called by an instance's event bus for every event it emits. */
  dispatchEvent(instance: MapInstance, name: string, data: unknown): void {
    for (const listener of this.eventListeners.get(name) ?? []) listener(instance, data);
  }

  orderedSystems(): readonly SystemDef[] {
    this.ordered ??= orderSystems(this.systems);
    return this.ordered;
  }

  /** The instance an entity is in (entity IDs are unique in the world). */
  instanceOf(entity: EntityId): MapInstance | undefined {
    return this.instances.of(entity);
  }

  /** The shared (or given) instance of a map. */
  instance(mapId: MapId, instanceKey = 'shared'): MapInstance | undefined {
    return this.instances.get(mapId, instanceKey);
  }

  /**
   * Advances one tick: every instance in key order runs intents, then
   * systems; then portal transfers happen in request order; then each
   * instance reports its events and changes.
   */
  step(): WorldTickResult {
    this.instances.releasePending();
    this.currentTick++;
    this.inStep = true;
    try {
      const instances = this.instances.list();
      const outcomes = instances.map((i) => i.run());
      const transfers: Transfer[] = [];
      for (const from of instances)
        for (const request of from.takeTransfers()) {
          const t = this.transfer(from, request.entity, request.to);
          if (t !== null) transfers.push(t);
        }
      return {
        tick: this.currentTick,
        instances: instances.map((i, n) => i.flush(outcomes[n] ?? [])),
        transfers,
      };
    } finally {
      this.inStep = false;
    }
  }

  private transfer(from: MapInstance, entity: EntityId, to: TransferTarget): Transfer | null {
    if (!from.entities.exists(entity)) return null;
    // Within one map the entity stays in its instance; to another map the map's policy decides.
    const target =
      to.map === from.mapId
        ? from
        : to.instance !== undefined && this.instances.get(to.map, to.instance.instanceKey) === to.instance
          ? to.instance
          : this.instances.resolve({
              map: to.map,
              entity,
              character: from.entities.get(entity, PlayerControlled)?.characterId ?? null,
              from: from.instanceKey,
              reason: 'portal',
            });
    const tile = target?.findFreeTile({ x: to.x, y: to.y, floor: to.floor }) ?? null;
    if (target === undefined || tile === null) {
      from.events.emit(TransferFailedEvent, {
        entity,
        map: to.map,
        reason: target !== undefined ? 'no_free_tile' : this.project.maps.has(to.map) ? 'no_instance' : 'unknown_map',
      });
      return null;
    }
    const components = from.entities.extract(entity);
    target.entities.adopt(entity, components);
    const pos = target.entities.get(entity, Position);
    if (pos !== undefined) target.entities.set(entity, Position, { ...pos, ...tile });
    const mov = target.entities.get(entity, Movement);
    if (mov !== undefined) target.entities.set(entity, Movement, { ...mov, path: [], step: null });
    return { entity, from, to: target };
  }

  /** A hash of the whole simulation state, for determinism checks. */
  hash(): string {
    const state = {
      tick: this.currentTick,
      rng: this.rng.state(),
      nextEntityId: this.nextEntityId,
      instances: this.instances.list().map((instance) => ({
        key: instance.key,
        tiles: instance.tileOverrides(),
        entities: instance.entities.ids().map((id) => ({
          id,
          components: instance.entities.componentsOf(id).map(([def, value]) => [def.id, value]),
        })),
      })),
    };
    return hashString(canonicalJson(state));
  }
}

/** Creates a world with the core systems and intents, and the shared instance of every map. */
export function createWorld(options: WorldOptions): World {
  const world = new World(options);
  registerMovement(world);
  for (const id of [...options.project.maps.keys()].sort()) world.instances.create(id as MapId);
  return world;
}
