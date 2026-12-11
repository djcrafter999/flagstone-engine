import type { EntityId } from '@flagstone-engine/schema';
import type { ComponentDef, ComponentRegistry, EntityStore } from '@flagstone-engine/sim';
import type { SavedComponent, SavedComponents } from './storage/storage.ts';

export interface RestoredComponents {
  /** Components to set, already migrated and checked against their schema. */
  readonly values: [ComponentDef, unknown][];
  /**
   * Saved components this server cannot use (unregistered, or saved by a
   * newer version). They are written back unchanged on the next save, so
   * turning a module off does not lose its data.
   */
  readonly kept: Record<string, SavedComponent>;
  /** One line per component that was dropped or kept, for the log. */
  readonly problems: string[];
}

/** Migrates saved components to the registered versions (02-architecture.md: migrations run on load). */
export function restoreComponents(saved: SavedComponents, registry: ComponentRegistry): RestoredComponents {
  const values: [ComponentDef, unknown][] = [];
  const kept: Record<string, SavedComponent> = {};
  const problems: string[] = [];
  for (const id of Object.keys(saved).sort()) {
    const entry = saved[id];
    if (entry === undefined) continue;
    const def = registry.get(id);
    if (def === undefined) {
      kept[id] = entry;
      problems.push(`${id}: not registered; kept unchanged`);
      continue;
    }
    if (!def.persist) continue;
    if (entry.version > def.version) {
      kept[id] = entry;
      problems.push(`${id}: saved as v${entry.version}, newer than v${def.version}; kept unchanged`);
      continue;
    }
    let data = entry.data;
    if (entry.version < def.version) {
      if (def.migrate === undefined) {
        problems.push(`${id}: saved as v${entry.version}, now v${def.version}, and no migrate(); dropped`);
        continue;
      }
      try {
        data = def.migrate(entry.data, entry.version);
      } catch (e) {
        problems.push(
          `${id}: migrate() from v${entry.version} threw ${e instanceof Error ? e.message : String(e)}; dropped`,
        );
        continue;
      }
    }
    const parsed = def.schema.safeParse(data);
    if (!parsed.success) {
      problems.push(`${id}: v${def.version} data does not match the schema; dropped`);
      continue;
    }
    values.push([def, parsed.data]);
  }
  return { values, kept, problems };
}

/** An entity's persisted components with their versions, plus components kept from loading. */
export function captureComponents(
  store: EntityStore,
  id: EntityId,
  kept: Readonly<Record<string, SavedComponent>> = {},
): SavedComponents {
  const out: Record<string, SavedComponent> = { ...kept };
  for (const [def, data] of store.componentsOf(id)) if (def.persist) out[def.id] = { version: def.version, data };
  return out;
}
