import type { EntityId, MapId } from '@flagstone-engine/schema';
import { defineServer, followPlaced } from '@flagstone-engine/server';
import { type MapInstance, Position, Unsaved } from '@flagstone-engine/sim';
import { Burst, Emitters, type ParticlesApi, particlesModule } from './shared.ts';

declare module '@flagstone-engine/sim' {
  interface ModuleApis {
    particles: ParticlesApi;
  }
}

/** The particles module's server part (Node): list it in `modules` in flagstone.config.ts. */
export const particles = defineServer(particlesModule, (ctx): ParticlesApi => {
  const { world } = ctx;
  const defs = ctx.content('particles');

  // Placed emitters: an invisible entity with the emitter in every instance of the map.
  followPlaced(ctx, 'emitter', (instance, p) => {
    const id = instance.entities.create();
    instance.entities.set(id, Unsaved, {});
    instance.entities.set(id, Position, { x: p.entity.x, y: p.entity.y, floor: p.entity.floor, facing: 'south' });
    instance.entities.set(id, Emitters, { ids: [p.props.particles] });
    return id;
  });

  const change = (entity: number, fn: (ids: readonly string[]) => string[]): boolean => {
    const instance = world.instanceOf(entity as EntityId);
    if (instance === undefined || !instance.entities.exists(entity as EntityId)) return false;
    const ids = instance.entities.get(entity as EntityId, Emitters)?.ids ?? [];
    instance.entities.set(entity as EntityId, Emitters, { ids: fn(ids) });
    return true;
  };

  const playersIn = (instance: MapInstance): EntityId[] =>
    ctx
      .players()
      .filter((p) => p.online && world.instanceOf(p.entity) === instance)
      .map((p) => p.entity);

  return {
    attach: (entity, id) => defs.has(id) && change(entity, (ids) => (ids.includes(id) ? [...ids] : [...ids, id])),
    detach: (entity, id) => change(entity, (ids) => ids.filter((x) => x !== id)),
    burst: (id, at) => {
      if (!defs.has(id)) return false;
      const instance =
        typeof at === 'number'
          ? world.instanceOf(at as EntityId)
          : world.instances.get(at.map as MapId, at.instance ?? 'shared');
      if (instance === undefined) return false;
      const where = typeof at === 'number' ? at : { x: at.x, y: at.y, floor: at.floor };
      ctx.notify(Burst, { id, at: where }, playersIn(instance));
      return true;
    },
  };
});
