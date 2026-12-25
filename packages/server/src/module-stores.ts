import type { ModuleStoreSave, Storage } from './storage/storage.ts';

/** A module's own persistent key-value store (the `module_kv` table). Values are JSON. */
export interface ModuleStore {
  get(key: string): unknown;
  set(key: string, value: unknown): void;
  delete(key: string): void;
  /** Keys in order, optionally only those starting with `prefix`. */
  keys(prefix?: string): readonly string[];
}

/**
 * The key-value stores of all modules (decision 0081). `store` writes at
 * once. `savedStore` keeps its writes here until the next save, which
 * commits them with the characters and maps. Both read the same keys and
 * see writes that are not saved yet.
 */
export class ModuleStores {
  private readonly storage: Storage;
  /** Unsaved writes by module and key: the value as JSON, or null for a deleted key. */
  private readonly unsaved = new Map<string, Map<string, string | null>>();

  constructor(storage: Storage) {
    this.storage = storage;
  }

  /** `ctx.store` of a module: a write is in the database when the call returns. */
  store(module: string): ModuleStore {
    return {
      ...this.reads(module),
      set: (key, value) => {
        this.storage.kvSet(module, key, value);
        this.unsaved.get(module)?.delete(key);
      },
      delete: (key) => {
        this.storage.kvDelete(module, key);
        this.unsaved.get(module)?.delete(key);
      },
    };
  }

  /** `ctx.savedStore` of a module: writes commit with the next save, or at once if the storage cannot do that. */
  savedStore(module: string): ModuleStore {
    if (this.storage.savesStore !== true) return this.store(module);
    const write = (key: string, json: string | null): void => {
      const writes = this.unsaved.get(module) ?? new Map<string, string | null>();
      this.unsaved.set(module, writes.set(key, json));
    };
    return {
      ...this.reads(module),
      set: (key, value) => {
        // Kept as JSON, so a later change to the object does not reach the save.
        const json = JSON.stringify(value) as string | undefined;
        if (json === undefined)
          throw new TypeError(
            `Module '${module}' stores a value under '${key}' that is not JSON; use delete() instead.`,
          );
        write(key, json);
      },
      delete: (key) => write(key, null),
    };
  }

  /** What the next save writes, or null if nothing is unsaved. Nothing is forgotten until `saved()`. */
  next(): ModuleStoreSave | null {
    const set: { module: string; key: string; value: unknown }[] = [];
    const removed: { module: string; key: string }[] = [];
    for (const [module, writes] of this.unsaved)
      for (const [key, json] of writes)
        if (json === null) removed.push({ module, key });
        else set.push({ module, key, value: JSON.parse(json) });
    return set.length + removed.length === 0 ? null : { set, removed };
  }

  /** The last `next()` was written. Call it right after. */
  saved(): void {
    this.unsaved.clear();
  }

  private reads(module: string): Pick<ModuleStore, 'get' | 'keys'> {
    return {
      get: (key) => {
        const json = this.unsaved.get(module)?.get(key);
        if (json === undefined) return this.storage.kvGet(module, key);
        return json === null ? undefined : JSON.parse(json);
      },
      keys: (prefix = '') => {
        const stored = this.storage.kvKeys(module, prefix);
        const writes = [...(this.unsaved.get(module) ?? [])].filter(([key]) => key.startsWith(prefix));
        if (writes.length === 0) return stored;
        const keys = new Set(stored);
        for (const [key, json] of writes)
          if (json === null) keys.delete(key);
          else keys.add(key);
        return [...keys].sort();
      },
    };
  }
}
