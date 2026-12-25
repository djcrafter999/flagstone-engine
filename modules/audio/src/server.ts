import type { EntityId, MapId } from '@flagstone-engine/schema';
import { defineServer } from '@flagstone-engine/server';
import { type AudioApi, audioModule, PlaySound } from './shared.ts';

declare module '@flagstone-engine/sim' {
  interface ModuleApis {
    audio: AudioApi;
  }
}

/** The audio module's server part (Node): list it in `modules` in flagstone.config.ts. */
export const audio = defineServer(audioModule, (ctx): AudioApi => {
  const { world } = ctx;
  const sounds = ctx.content('sounds');
  return {
    play: (id, at, to) => {
      if (!sounds.has(id)) return false;
      const where = at === null || typeof at === 'number' ? at : { x: at.x, y: at.y, floor: at.floor };
      if (to !== undefined) {
        ctx.notify(PlaySound, { id, at: where }, to as EntityId[]);
        return true;
      }
      if (at === null) {
        ctx.notify(PlaySound, { id, at: null }, 'all');
        return true;
      }
      // An entity: the players in its copy of the map. A point: the players on
      // that map, in every copy of it (a perParty map has no shared copy)
      // unless the point names one.
      const oneCopy = typeof at === 'number' || at.instance !== undefined;
      const instance =
        typeof at === 'number'
          ? world.instanceOf(at as EntityId)
          : at.instance === undefined
            ? undefined
            : world.instances.get(at.map as MapId, at.instance);
      if (oneCopy && instance === undefined) return false;
      const map = typeof at === 'number' ? undefined : (at.map as MapId);
      if (map !== undefined && !world.project.maps.has(map)) return false;
      const players = ctx
        .players()
        .filter((p) => {
          if (!p.online) return false;
          const there = world.instanceOf(p.entity);
          return oneCopy ? there === instance : there?.mapId === map;
        })
        .map((p) => p.entity);
      ctx.notify(PlaySound, { id, at: where }, players);
      return true;
    },
  };
});
