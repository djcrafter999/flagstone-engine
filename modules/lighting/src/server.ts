import type { EntityId } from '@flagstone-engine/schema';
import { defineServer, followPlaced } from '@flagstone-engine/server';
import { Position, Unsaved } from '@flagstone-engine/sim';
import {
  dayFraction,
  formatTime,
  type LightingApi,
  LightSchema,
  LightSource,
  lightingModule,
  minutesOf,
  offsetFor,
  TimeSet,
  TimeText,
} from './shared.ts';

declare module '@flagstone-engine/sim' {
  interface ModuleApis {
    lighting: LightingApi;
  }
}

/** How often the time of day is saved, so a restart continues the day (ms of server time). */
const SAVE_EVERY_MS = 10_000;

/** The lighting module's server part (Node): list it in `modules` in flagstone.config.ts. */
export const lighting = defineServer(lightingModule, (ctx): LightingApi => {
  const { config, world, store } = ctx;
  const serverMs = (): number => (world.tick * 1000) / world.tickRate;
  // A restart continues the saved time of day.
  const saved = store.get('fraction');
  let offsetMs = typeof saved === 'number' ? offsetFor(saved, serverMs(), config) : 0;
  const fraction = (): number => dayFraction(serverMs(), offsetMs, config);

  let lastSave = -1;
  ctx.system({
    id: 'lighting:save-time',
    run: () => {
      const tick = world.tick;
      const every = world.ticksFor(SAVE_EVERY_MS);
      if (tick === lastSave || tick % every !== 0) return;
      lastSave = tick;
      store.set('fraction', fraction());
    },
  });

  ctx.onPlayerArrive((_instance, entity) => ctx.notify(TimeSet, { offsetMs }, [entity]));

  const setTime = (text: string): boolean => {
    if (!TimeText.safeParse(text).success) return false;
    offsetMs = offsetFor(minutesOf(text) / (24 * 60), serverMs(), config);
    store.set('fraction', fraction());
    ctx.notify(TimeSet, { offsetMs }, 'all');
    return true;
  };

  // Placed lights: an invisible entity with the light in every instance of the map.
  followPlaced(ctx, 'light', (instance, p) => {
    const id = instance.entities.create();
    instance.entities.set(id, Unsaved, {});
    instance.entities.set(id, Position, { x: p.entity.x, y: p.entity.y, floor: p.entity.floor, facing: 'south' });
    instance.entities.set(id, LightSource, p.props);
    return id;
  });

  ctx.command({
    name: 'lighting:time',
    role: 'admin',
    usage: '[HH:MM]',
    description: 'Shows the time of day, or sets it for everyone.',
    run: ([text]) => {
      if (text === undefined) return { ok: true, output: `It is ${formatTime(fraction())}.` };
      if (!setTime(text)) return { ok: false, output: `'${text}' is not a time: use HH:MM, e.g. 21:00.` };
      return { ok: true, output: `The time is now ${formatTime(fraction())}.` };
    },
  });

  return {
    config,
    fraction,
    time: () => formatTime(fraction()),
    setTime,
    setLight: (entity, light) => {
      const instance = world.instanceOf(entity as EntityId);
      if (instance === undefined || !instance.entities.exists(entity as EntityId)) return false;
      // Components are not removed (deltas only replace them): an off light has no intensity.
      if (light === null) {
        if (instance.entities.has(entity as EntityId, LightSource))
          instance.entities.set(entity as EntityId, LightSource, {
            radius: 0,
            color: '#000000',
            intensity: 0,
            flicker: 0,
          });
        return true;
      }
      const parsed = LightSchema.safeParse(light);
      if (!parsed.success) return false;
      instance.entities.set(entity as EntityId, LightSource, parsed.data);
      return true;
    },
  };
});
