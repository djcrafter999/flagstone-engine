import type { EntityId } from '@flagstone-engine/schema';
import type { ComponentDef, ComponentValue } from './components.ts';

/** What changed in a store since the last `takeChanges()`. */
export interface StoreChanges {
  /** Entities created (and still alive), ascending. */
  readonly created: readonly EntityId[];
  /** Entities destroyed (that existed before), ascending. */
  readonly removed: readonly EntityId[];
  /** Entities whose components were set (including new ones), with the component IDs, ascending. */
  readonly updated: readonly { readonly id: EntityId; readonly components: readonly string[] }[];
}

/** Told by a store which entities are in it, right when that changes. */
export interface EntityPresence {
  added(id: EntityId): void;
  removed(id: EntityId): void;
}

const ascending = (a: number, b: number): number => a - b;

/**
 * Entities and their components for one map instance. Values are treated as
 * immutable: `set` replaces a component and marks it dirty.
 */
export class EntityStore {
  private readonly alive = new Set<EntityId>();
  private readonly data = new Map<string, Map<EntityId, unknown>>();
  private readonly defs = new Map<string, ComponentDef>();
  private created = new Set<EntityId>();
  private removed = new Set<EntityId>();
  private dirty = new Map<EntityId, Set<string>>();

  private readonly allocate: () => EntityId;
  private readonly watchers = new Map<string, ((id: EntityId) => void)[]>();
  private readonly changeWatchers: ((id: EntityId, def: ComponentDef) => void)[] = [];
  private readonly destroyWatchers: ((id: EntityId) => void)[] = [];
  private readonly presence: EntityPresence | undefined;

  /** `allocate` is shared across instances so IDs are unique in the world; `presence` hears who is here. */
  constructor(allocate: () => EntityId, presence?: EntityPresence) {
    this.allocate = allocate;
    this.presence = presence;
  }

  create(): EntityId {
    const id = this.allocate();
    this.alive.add(id);
    this.presence?.added(id);
    this.created.add(id);
    return id;
  }

  /** Calls `fn` after every `set` of this component. Used by indexes. */
  watch(def: ComponentDef, fn: (id: EntityId) => void): void {
    const list = this.watchers.get(def.id) ?? [];
    list.push(fn);
    this.watchers.set(def.id, list);
  }

  /** Calls `fn` after every `set` of any component. Used to know what to save. */
  watchChanges(fn: (id: EntityId, def: ComponentDef) => void): void {
    this.changeWatchers.push(fn);
  }

  /** Calls `fn` before an entity is destroyed (or moved to another store). */
  watchDestroy(fn: (id: EntityId) => void): void {
    this.destroyWatchers.push(fn);
  }

  /**
   * Removes an entity and returns its components, to be adopted by another
   * instance's store under the same ID (a map transfer).
   */
  extract(id: EntityId): [ComponentDef, unknown][] {
    const components = this.componentsOf(id);
    this.destroy(id);
    return components;
  }

  /** Adds an entity with a world-unique ID taken from another store, with its components. */
  adopt(id: EntityId, components: readonly [ComponentDef, unknown][]): void {
    if (this.alive.has(id)) throw new Error(`Entity ${id} already exists here.`);
    this.alive.add(id);
    this.presence?.added(id);
    this.created.add(id);
    this.removed.delete(id);
    for (const [def, value] of components) this.setRaw(id, def, value);
  }

  destroy(id: EntityId): void {
    if (!this.alive.has(id)) return;
    for (const fn of this.destroyWatchers) fn(id);
    this.alive.delete(id);
    this.presence?.removed(id);
    for (const values of this.data.values()) values.delete(id);
    this.dirty.delete(id);
    if (!this.created.delete(id)) this.removed.add(id);
  }

  exists(id: EntityId): boolean {
    return this.alive.has(id);
  }

  get<C extends ComponentDef>(id: EntityId, def: C): ComponentValue<C> | undefined {
    // Values are only ever stored through set(), which takes ComponentValue<C> for this def's ID.
    return this.data.get(def.id)?.get(id) as ComponentValue<C> | undefined;
  }

  has(id: EntityId, def: ComponentDef): boolean {
    return this.data.get(def.id)?.has(id) ?? false;
  }

  set<C extends ComponentDef>(id: EntityId, def: C, value: ComponentValue<C>): void {
    this.setRaw(id, def, value);
  }

  private setRaw(id: EntityId, def: ComponentDef, value: unknown): void {
    if (!this.alive.has(id)) throw new Error(`Entity ${id} does not exist.`);
    let values = this.data.get(def.id);
    if (values === undefined) {
      values = new Map();
      this.data.set(def.id, values);
      this.defs.set(def.id, def);
    }
    values.set(id, value);
    {
      let set = this.dirty.get(id);
      if (set === undefined) {
        set = new Set();
        this.dirty.set(id, set);
      }
      set.add(def.id);
    }
    for (const fn of this.watchers.get(def.id) ?? []) fn(id);
    for (const fn of this.changeWatchers) fn(id, def);
  }

  /** All living entities, ascending. */
  ids(): EntityId[] {
    return [...this.alive].sort(ascending);
  }

  /** Living entities that have every given component, ascending. */
  with(...defs: ComponentDef[]): EntityId[] {
    const [first, ...rest] = defs;
    if (first === undefined) return this.ids();
    const base = this.data.get(first.id);
    if (base === undefined) return [];
    return [...base.keys()].filter((id) => rest.every((d) => this.has(id, d))).sort(ascending);
  }

  /** An entity's components as `[definition, value]`, sorted by component ID. */
  componentsOf(id: EntityId): [ComponentDef, unknown][] {
    const out: [ComponentDef, unknown][] = [];
    for (const [cid, values] of this.data) {
      const def = this.defs.get(cid);
      if (def !== undefined && values.has(id)) out.push([def, values.get(id)]);
    }
    return out.sort(([a], [b]) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }

  takeChanges(): StoreChanges {
    const changes: StoreChanges = {
      created: [...this.created].sort(ascending),
      removed: [...this.removed].sort(ascending),
      updated: [...this.dirty.entries()]
        .sort(([a], [b]) => a - b)
        .map(([id, set]) => ({ id, components: [...set].sort() })),
    };
    this.created = new Set();
    this.removed = new Set();
    this.dirty = new Map();
    return changes;
  }
}
