import type { EntityId } from '@flagstone-engine/schema';
import type { MapInstance, ModuleDef } from '@flagstone-engine/sim';
import type { z } from 'zod';
import type { PlacedOf, ServerContext } from './module-host.ts';

/**
 * Keeps one entity per placed entity of a module's type in every instance
 * of its map (decision 0047): spawned at boot and when an instance is
 * created, and spawned again when a live edit or hot reload adds, changes
 * or removes the placed entity. `spawn` makes the entity (give it
 * `Unsaved` so it is not saved with the map) and may return null to skip.
 * Lights and particle emitters use it.
 */
export function followPlaced<M extends ModuleDef, K extends keyof NonNullable<M['entityTypes']> & string>(
  ctx: ServerContext<M>,
  type: K,
  spawn: (instance: MapInstance, placed: PlacedOf<z.output<NonNullable<M['entityTypes']>[K]>>) => EntityId | null,
): void {
  type Placed = PlacedOf<z.output<NonNullable<M['entityTypes']>[K]>>;
  /** Spawned entities by placed key (`map/id`), then by instance. */
  const spawned = new Map<string, Map<MapInstance, EntityId>>();
  const keyOf = (p: Placed): string => `${p.mapId}/${p.entity.id}`;
  const add = (p: Placed, instance: MapInstance): void => {
    const id = spawn(instance, p);
    if (id === null) return;
    let byInstance = spawned.get(keyOf(p));
    if (byInstance === undefined) {
      byInstance = new Map();
      spawned.set(keyOf(p), byInstance);
    }
    byInstance.set(instance, id);
  };
  const addEverywhere = (p: Placed): void => {
    for (const instance of ctx.world.instances.list()) if (instance.mapId === p.mapId) add(p, instance);
  };
  const remove = (p: Placed): void => {
    for (const [instance, id] of spawned.get(keyOf(p)) ?? []) instance.entities.destroy(id);
    spawned.delete(keyOf(p));
  };
  for (const p of ctx.placed(type)) addEverywhere(p);
  ctx.onInstanceCreated((instance) => {
    for (const p of ctx.placed(type)) if (p.mapId === instance.mapId) add(p, instance);
  });
  ctx.onInstanceReleased((instance) => {
    for (const byInstance of spawned.values()) byInstance.delete(instance);
  });
  ctx.onPlacedChanged(type, (change) => {
    for (const p of change.removed) remove(p);
    for (const { before, after } of change.updated) {
      remove(before);
      addEverywhere(after);
    }
    for (const p of change.added) addEverywhere(p);
  });
}
