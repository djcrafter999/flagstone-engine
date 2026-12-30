import type { EntityId, MapId, PlacedEntity, Project } from '@flagstone-engine/schema';
import { formatProblem } from '@flagstone-engine/schema';
import {
  type EventDef,
  type InstancePolicy,
  type IntentDef,
  type IntentHandler,
  type MapInstance,
  type ModuleAccess,
  type ModuleApis,
  type ModuleConfig,
  type ModuleDef,
  reject,
  resolveModules,
  type SystemDef,
  type World,
} from '@flagstone-engine/sim';
import type { z } from 'zod';
import type { AdminCommand } from './admin.ts';
import type { PlayerInfo } from './game-server.ts';
import { type ModuleStore, ModuleStores } from './module-stores.ts';
import type { Storage } from './storage/storage.ts';

/** Module content of one type, read from the project on every access, so hot reload reaches modules. */
class ContentView implements ReadonlyMap<string, unknown> {
  readonly #entries: () => ReadonlyMap<string, { readonly value: unknown }> | undefined;
  constructor(entries: () => ReadonlyMap<string, { readonly value: unknown }> | undefined) {
    this.#entries = entries;
  }
  get size(): number {
    return this.#entries()?.size ?? 0;
  }
  get(key: string): unknown {
    return this.#entries()?.get(key)?.value;
  }
  has(key: string): boolean {
    return this.#entries()?.has(key) ?? false;
  }
  *entries(): MapIterator<[string, unknown]> {
    for (const [k, e] of this.#entries() ?? []) yield [k, e.value];
  }
  *keys(): MapIterator<string> {
    for (const k of this.#entries()?.keys() ?? []) yield k;
  }
  *values(): MapIterator<unknown> {
    for (const e of this.#entries()?.values() ?? []) yield e.value;
  }
  [Symbol.iterator](): MapIterator<[string, unknown]> {
    return this.entries();
  }
  forEach(callback: (value: unknown, key: string, map: ReadonlyMap<string, unknown>) => void): void {
    for (const [k, v] of this.entries()) callback(v, k, this);
  }
}

/** What a module's server part receives (05-modules.md). */
export interface ServerContext<M extends ModuleDef> extends ModuleAccess {
  readonly module: M;
  readonly config: ModuleConfig<M>;
  readonly world: World;
  /**
   * The module's key-value store. A write is in the database when the call
   * returns, so after a crash it can be ahead of characters and maps, which
   * come back as of the last save.
   */
  readonly store: ModuleStore;
  /**
   * The same store (same keys and values), except that writes commit with
   * the next save, in one transaction with every character and map. Use it
   * for a record that belongs to something in the world, such as an item
   * taken or a tile built: a crash keeps both or neither. Reads, here and
   * in `store`, see unsaved writes. Of two writes to one key, the later
   * call wins. A custom `Storage` without `savesStore` writes at once.
   */
  readonly savedStore: ModuleStore;
  /** Adds a system. Its ID starts with `<module id>:`. */
  system(def: SystemDef): void;
  /** Handles one of the module's own intents. */
  intent<S extends z.ZodType>(def: IntentDef<S>, handler: IntentHandler<S>): void;
  /** Runs before every intent (any module's or the core's); return a reject code to refuse it. */
  guard(check: (instance: MapInstance, entity: EntityId, intent: string) => string | undefined): void;
  /**
   * Runs before one intent (any module's or the core's) with its validated
   * data; return a reject code to refuse it. It comes after the guards for
   * every intent, just before the handler, so nothing is paid or moved yet.
   * It sees what players send, not calls between modules (`building.place`).
   */
  guard<S extends z.ZodType>(
    def: IntentDef<S>,
    check: (instance: MapInstance, entity: EntityId, data: z.output<S>) => string | undefined,
  ): void;
  /** Listens to an event (any module's, or the core's) in every instance. */
  on<S extends z.ZodType>(def: EventDef<S>, listener: (instance: MapInstance, data: z.output<S>) => void): void;
  /**
   * Adds a command. Its name starts with the module ID (`stats:` or
   * `stats-`); a `player` command may add short `aliases` without it. An
   * alias another command has stops the start.
   */
  command(def: AdminCommand): void;
  /** Runs when a character enters the world (after its saved components are restored). */
  onPlayerEnter(listener: (instance: MapInstance, entity: EntityId) => void): void;
  /**
   * Runs each time a player's client is sent a map (`enter`): entering the
   * world, a portal to another map, a reconnect. Send what the client needs
   * about the map here (`notify` arrives after the `enter`).
   */
  onPlayerArrive(listener: (instance: MapInstance, entity: EntityId) => void): void;
  /** Runs when a character leaves the world, before it is saved for the last time. */
  onPlayerLeave(listener: (instance: MapInstance, entity: EntityId) => void): void;
  /**
   * Provides an instance policy the module declares in `instancePolicies`:
   * which instance key of a map an entering player or entity gets.
   * Deterministic; return `'shared'` to send it to the shared instance.
   */
  instancePolicy(name: keyof NonNullable<M['instancePolicies']> & string, resolve: InstancePolicy): void;
  /**
   * Runs after a map instance is created (a policy asked for a new key); not for the shared instances made at
   * boot. On a map with `persistence`, what was saved under that key is already in it.
   */
  onInstanceCreated(listener: (instance: MapInstance) => void): void;
  /** Runs before an instance is released (`world.instances.release`); its entities are still in it. */
  onInstanceReleased(listener: (instance: MapInstance) => void): void;
  /** Writes a line to the server log, prefixed with the module ID. */
  log(line: string): void;
  /** The game's objects of one of this module's content types, by ID. */
  content<K extends keyof NonNullable<M['contentTypes']> & string>(
    type: K,
  ): ReadonlyMap<string, z.output<NonNullable<M['contentTypes']>[K]>>;
  /**
   * Placed map entities of one of this module's entity types, with parsed
   * props, in map and file order. The list stays current: live edits and
   * hot reload change it in place (see `onPlacedChanged`).
   */
  placed<K extends keyof NonNullable<M['entityTypes']> & string>(
    type: K,
  ): readonly PlacedOf<z.output<NonNullable<M['entityTypes']>[K]>>[];
  /** Runs after placed entities of one of this module's types were added, removed or changed (live edit, hot reload). */
  onPlacedChanged<K extends keyof NonNullable<M['entityTypes']> & string>(
    type: K,
    handler: (change: PlacedChange<z.output<NonNullable<M['entityTypes']>[K]>>) => void,
  ): void;
  /**
   * Reports what in the running world uses content objects of a type (any
   * module's type, e.g. `items`), as short descriptions (`bob's bag`,
   * `ground item at town (3, 4)`). The live editor refuses to remove
   * content that something uses.
   */
  contentUsers(type: string, users: (id: string) => readonly string[]): void;
  /** Characters in the world (online or lingering), by entity ID. */
  players(): readonly PlayerInfo[];
  /** The player whose character has this name (any case). */
  findPlayer(name: string): PlayerInfo | undefined;
  /**
   * A character by its ID (`char:<n>`) or name (any case), also while it is
   * not in the world. Undefined if there is none (never made, or deleted).
   * It asks the database, so do not call it every tick.
   */
  character(idOrName: string): CharacterInfo | undefined;
  /** Sends an event to some players' clients now, wherever they are (`'all'`: every playing client). */
  notify<S extends z.ZodType>(event: EventDef<S>, data: z.output<S>, to: readonly EntityId[] | 'all'): void;
  /**
   * Runs a game script by ID in an instance (a content field named it) and
   * returns its result. Unknown IDs throw. Called during `setup`, the script
   * runs once every module is set up, and this returns undefined.
   */
  runScript(id: string, instance: MapInstance, args: unknown): unknown;
  /**
   * Saves these players' characters soon, in one transaction with every
   * other unsaved change: all of it or none (a trade). During a tick the
   * save runs at its end, when every change of the tick is known; between
   * ticks it runs now. Returns false if a save between ticks failed (it is
   * logged and retried at the next interval). Entities that are not players
   * are skipped.
   */
  saveNow(entities: readonly EntityId[]): boolean;
}

/** A character of the game, in the world or not (`ctx.character`). */
export interface CharacterInfo {
  /** `char:<n>`, as in the core `PlayerControlled` component. */
  readonly id: string;
  readonly name: string;
  /** Its entity while it is in the world (online or lingering), else null. */
  readonly entity: EntityId | null;
}

/** A placed entity of a module's type on a map template. */
export interface PlacedOf<P> {
  readonly mapId: MapId;
  readonly entity: PlacedEntity;
  readonly props: P;
}

/** Placed entities of one type that changed on one map. `updated` pairs share the entity ID. */
export interface PlacedChange<P> {
  readonly mapId: MapId;
  readonly added: readonly PlacedOf<P>[];
  readonly removed: readonly PlacedOf<P>[];
  readonly updated: readonly { readonly before: PlacedOf<P>; readonly after: PlacedOf<P> }[];
}

/** The server part of a module: `export const stats = defineServer(statsModule, (ctx) => api)`. */
export interface ServerModule<M extends ModuleDef = ModuleDef, Api = unknown> {
  readonly kind: 'flagstone:server-module';
  readonly def: M;
  readonly setup: (ctx: ServerContext<M>) => Api;
}

/** Declares the server part of a module. `setup` runs once at boot, in dependency order, and returns the public API. */
export function defineServer<M extends ModuleDef, Api>(
  def: M,
  setup: (ctx: ServerContext<M>) => Api,
): ServerModule<M, Api> {
  return { kind: 'flagstone:server-module', def, setup };
}

/** Thrown when the config's module list has problems; `problems` carry codes and fixes. */
export class ModuleSetupError extends Error {
  readonly problems: readonly string[];
  constructor(lines: readonly string[]) {
    super(`Modules could not be set up:\n${lines.join('\n')}`);
    this.problems = lines;
  }
}

/** What the server gives its modules to work with. */
export interface ModuleHostOptions {
  readonly project: Project;
  readonly world: World;
  readonly storage: Storage;
  /**
   * Makes a module's `ctx.store` and `ctx.savedStore`, for a host that writes
   * the latter with its saves. Default: both write to `storage` at once.
   */
  readonly stores?: { store(module: string): ModuleStore; savedStore(module: string): ModuleStore };
  readonly commands: { register(command: AdminCommand): void };
  readonly log: (line: string) => void;
  /** Config file name for problem locations. */
  readonly configFile: string;
  readonly players?: () => readonly PlayerInfo[];
  readonly notify?: (name: string, data: unknown, to: readonly EntityId[] | 'all') => void;
  readonly saveNow?: (entities: readonly EntityId[]) => boolean;
}

/** Enabled modules and their APIs, set up in dependency order. */
export class ModuleHost implements ModuleAccess {
  /** Enabled modules in setup order. */
  readonly enabled: readonly { readonly id: string; readonly version: string }[];
  /** Content types of the enabled modules, by folder name. */
  readonly contentTypes: Readonly<Record<string, z.ZodType>>;
  /** Content types kept from the browser (`serverOnlyContent` of the enabled modules). */
  readonly serverOnlyContent: readonly string[];
  private readonly apis = new Map<string, unknown>();
  private readonly enterListeners: ((instance: MapInstance, entity: EntityId) => void)[] = [];
  private readonly arriveListeners: ((instance: MapInstance, entity: EntityId) => void)[] = [];
  private readonly leaveListeners: ((instance: MapInstance, entity: EntityId) => void)[] = [];
  /** Live lists of placed module entities by type, with the type's props schema and change handlers. */
  private readonly placedLists = new Map<
    string,
    { schema: z.ZodType; list: PlacedOf<unknown>[]; handlers: ((change: PlacedChange<unknown>) => void)[] }
  >();
  private readonly users = new Map<string, ((id: string) => readonly string[])[]>();
  private readonly project: Project;

  constructor(entries: readonly unknown[], options: ModuleHostOptions) {
    const { modules, problems, contentTypes, serverOnlyContent } = resolveModules<ServerModule>(
      entries,
      'flagstone:server-module',
      options.configFile,
    );
    this.contentTypes = contentTypes;
    this.serverOnlyContent = serverOnlyContent;
    if (problems.length > 0) throw new ModuleSetupError(problems.map(formatProblem));
    this.project = options.project;
    this.enabled = modules.map((m) => ({ id: m.def.id, version: m.def.version }));
    const ids = new Set(modules.map((m) => m.def.id));
    const { world } = options;
    const direct = new ModuleStores(options.storage);
    const stores = options.stores ?? { store: (id) => direct.store(id), savedStore: (id) => direct.store(id) };
    for (const m of modules) for (const c of Object.values(m.def.components ?? {})) world.components.register(c);
    // Scripts asked for while modules are still being set up (an NPC spawner's
    // onSpawn at boot) run once every module's API is enabled, so they may use any.
    let booting = true;
    const deferred: (() => void)[] = [];
    for (const m of modules) {
      const def = m.def;
      const id = def.id;
      const declared = new Set([...def.dependsOn, ...def.optionalDependsOn]);
      const own = (name: string, what: string): void => {
        if (!name.startsWith(`${id}:`) && !name.startsWith(`${id}-`))
          throw new Error(`Module '${id}' registers ${what} '${name}'; its name must start with '${id}:'.`);
      };
      const ownIntents = new Set(Object.values(def.intents ?? {}).map((i) => i.name));
      const ctx: ServerContext<ModuleDef> = {
        module: def,
        config: m.config as ModuleConfig<ModuleDef>,
        world,
        store: stores.store(id),
        savedStore: stores.savedStore(id),
        has: (other) => ids.has(other),
        use: <K extends keyof ModuleApis>(other: K): ModuleApis[K] => {
          if (!declared.has(other))
            throw new Error(
              `Module '${id}' uses '${other}' without declaring it; add it to dependsOn or optionalDependsOn.`,
            );
          return this.use(other);
        },
        system: (s) => {
          own(s.id, 'system');
          world.registerSystem(s);
        },
        intent: (i, handler) => {
          if (!ownIntents.has(i.name))
            throw new Error(`Module '${id}' handles intent '${i.name}', which is not in its definition's intents.`);
          world.intents.register(i, handler);
        },
        on: (event, listener) => world.onEvent(event, listener),
        guard: (
          first: IntentDef | ((instance: MapInstance, entity: EntityId, intent: string) => string | undefined),
          check?: (instance: MapInstance, entity: EntityId, data: never) => string | undefined,
        ) => {
          const refuse = (code: string | undefined) => (code === undefined ? undefined : reject(code));
          if (typeof first === 'function')
            world.intents.guard((instance, intent) => refuse(first(instance, intent.entity, intent.name)));
          else if (check !== undefined)
            // The registry parses the data with the definition's schema, which `check` is typed by.
            world.intents.guardIntent(first, (instance, entity, data) =>
              refuse(check(instance, entity, data as never)),
            );
        },
        command: (c) => {
          own(c.name, 'command');
          options.commands.register(c);
        },
        instancePolicy: (name, resolve) => {
          if (def.instancePolicies?.[name] === undefined)
            throw new Error(
              `Module '${id}' provides instance policy '${name}', which is not in its definition's instancePolicies.`,
            );
          world.instances.registerPolicy(name, resolve);
        },
        onInstanceCreated: (listener) => world.instances.onCreated(listener),
        onInstanceReleased: (listener) => world.instances.onReleased(listener),
        onPlayerEnter: (listener) => this.enterListeners.push(listener),
        onPlayerArrive: (listener) => this.arriveListeners.push(listener),
        onPlayerLeave: (listener) => this.leaveListeners.push(listener),
        log: (line) => options.log(`[${id}] ${line}`),
        content: (type) => {
          if (def.contentTypes?.[type] === undefined) throw new Error(`Module '${id}' has no content type '${type}'.`);
          // A live view: `flagstone dev` swaps content in place on hot reload.
          return new ContentView(() => options.project.content.get(type));
        },
        placed: (type) => {
          const schema = def.entityTypes?.[type];
          if (schema === undefined) throw new Error(`Module '${id}' has no entity type '${type}'.`);
          return this.placedList(type, schema).list;
        },
        onPlacedChanged: (type, handler) => {
          const schema = def.entityTypes?.[type];
          if (schema === undefined) throw new Error(`Module '${id}' has no entity type '${type}'.`);
          // The handler's props type is the module's own; the host stores them untyped.
          this.placedList(type, schema).handlers.push(handler as (change: PlacedChange<unknown>) => void);
        },
        contentUsers: (type, users) => {
          const list = this.users.get(type) ?? [];
          list.push(users);
          this.users.set(type, list);
        },
        runScript: (scriptId, instance, args) => {
          if (!booting) return world.scripts.run(scriptId, instance, args);
          if (!world.scripts.has(scriptId)) throw new Error(`Unknown script '${scriptId}'.`);
          deferred.push(() => world.scripts.run(scriptId, instance, args));
          return undefined;
        },
        players: () => options.players?.() ?? [],
        findPlayer: (name) => {
          const lower = name.toLowerCase();
          return (options.players?.() ?? []).find((p) => p.name.toLowerCase() === lower);
        },
        character: (idOrName) => {
          const [, digits] = /^char:(\d{1,15})$/.exec(idOrName) ?? [];
          const record =
            digits === undefined
              ? options.storage.characterByName(idOrName)
              : options.storage.characterById(Number(digits));
          if (record === undefined) return undefined;
          const player = (options.players?.() ?? []).find((p) => p.characterId === record.id);
          return { id: `char:${record.id}`, name: record.name, entity: player?.entity ?? null };
        },
        notify: (event, data, to) => options.notify?.(event.name, data, to),
        saveNow: (entities) => options.saveNow?.(entities) ?? false,
      };
      const api = m.part === undefined ? undefined : m.part.setup(ctx);
      this.apis.set(id, api);
    }
    world.modules = this;
    booting = false;
    for (const run of deferred) run();
  }

  has(id: string): boolean {
    return this.apis.has(id);
  }

  use<K extends keyof ModuleApis>(id: K): ModuleApis[K] {
    if (!this.apis.has(id)) throw new Error(`Module '${String(id)}' is not enabled; check with has('${String(id)}').`);
    // The module registered under this ID declared this API type through ModuleApis.
    return this.apis.get(id) as ModuleApis[K];
  }

  private placedList(type: string, schema: z.ZodType) {
    let entry = this.placedLists.get(type);
    if (entry === undefined) {
      const list: PlacedOf<unknown>[] = [];
      for (const mapId of [...this.project.maps.keys()].sort())
        list.push(...parsePlaced(mapId as MapId, this.project.maps.get(mapId)?.entities ?? [], type, schema));
      entry = { schema, list, handlers: [] };
      this.placedLists.set(type, entry);
    }
    return entry;
  }

  /**
   * A map's placed entities changed from `before` to `after` (the map's
   * `entities` already holds `after`): updates the live lists and tells
   * the modules that listen, by type.
   */
  placedChanged(mapId: MapId, before: readonly PlacedEntity[], after: readonly PlacedEntity[]): void {
    for (const [type, entry] of this.placedLists) {
      const was = parsePlaced(mapId, before, type, entry.schema);
      const now = parsePlaced(mapId, after, type, entry.schema);
      const wasById = new Map(was.map((p) => [p.entity.id, p]));
      const nowById = new Map(now.map((p) => [p.entity.id, p]));
      const added = now.filter((p) => !wasById.has(p.entity.id));
      const removed = was.filter((p) => !nowById.has(p.entity.id));
      const updated = now.flatMap((p) => {
        const b = wasById.get(p.entity.id);
        return b === undefined || JSON.stringify(b.entity) === JSON.stringify(p.entity)
          ? []
          : [{ before: b, after: p }];
      });
      if (added.length + removed.length + updated.length === 0) continue;
      // Rebuild the list in map order, keeping the array object modules hold.
      const rest = entry.list.filter((p) => p.mapId !== mapId);
      const all = [...rest, ...now].sort((a, b) => (a.mapId < b.mapId ? -1 : a.mapId > b.mapId ? 1 : 0));
      entry.list.splice(0, entry.list.length, ...all);
      for (const handler of entry.handlers) handler({ mapId, added, removed, updated });
    }
  }

  /** What in the running world uses a content object, as modules report it. */
  contentUsers(type: string, id: string): string[] {
    return (this.users.get(type) ?? []).flatMap((f) => [...f(id)]);
  }

  playerEntered(instance: MapInstance, entity: EntityId): void {
    for (const listener of this.enterListeners) listener(instance, entity);
  }

  playerArrived(instance: MapInstance, entity: EntityId): void {
    for (const listener of this.arriveListeners) listener(instance, entity);
  }

  playerLeaving(instance: MapInstance, entity: EntityId): void {
    for (const listener of this.leaveListeners) listener(instance, entity);
  }
}

function parsePlaced(
  mapId: MapId,
  entities: readonly PlacedEntity[],
  type: string,
  schema: z.ZodType,
): PlacedOf<unknown>[] {
  const out: PlacedOf<unknown>[] = [];
  for (const entity of entities) {
    if (entity.type !== type) continue;
    const props = schema.safeParse(entity.props);
    if (props.success) out.push({ mapId, entity, props: props.data });
  }
  return out;
}
