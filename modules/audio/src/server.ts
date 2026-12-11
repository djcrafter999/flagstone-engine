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
      const instance =
        typeof at === 'number' ? world.instanceOf(at as EntityId) : world.instances.get(at.map as MapId, 'shared');
      if (instance === undefined) return false;
      const players = ctx
        .players()
        .filter((p) => p.online && world.instanceOf(p.entity) === instance)
        .map((p) => p.entity);
      ctx.notify(PlaySound, { id, at: where }, players);
      return true;
    },
  };
});
