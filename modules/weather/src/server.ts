import type { EntityId, MapId } from '@flagstone-engine/schema';
import { defineServer } from '@flagstone-engine/server';
import type { MapInstance } from '@flagstone-engine/sim';
import { type MapWeather, MapWeatherSchema, type WeatherApi, WeatherChanged, weatherModule } from './shared.ts';

declare module '@flagstone-engine/sim' {
  interface ModuleApis {
    weather: WeatherApi;
  }
}

interface State {
  id: string | null;
  /** Tick of the next pick (fixed weather: never). */
  next: number;
  /** The map property this state came from: a new value (live edit) starts over. */
  source: unknown;
}

/** The weather module's server part (Node): list it in `modules` in flagstone.config.ts. */
export const weather = defineServer(weatherModule, (ctx): WeatherApi => {
  const { world } = ctx;
  const kinds = ctx.content('weather');
  const states = new Map<MapInstance, State>();

  const specOf = (instance: MapInstance): MapWeather | null => {
    const raw = instance.map.meta.properties['weather'];
    if (raw === undefined) return null;
    const parsed = MapWeatherSchema.safeParse(raw);
    return parsed.success ? parsed.data : null;
  };
  const known = (id: string): string | null => (id !== 'clear' && kinds.has(id) ? id : null);

  /** Picks by weight with the world's RNG (deterministic). */
  const roll = (spec: Exclude<MapWeather, string>): string | null => {
    const total = spec.kinds.reduce((n, k) => n + k.weight, 0);
    let r = world.rng.next() * total;
    for (const k of spec.kinds) {
      r -= k.weight;
      if (r < 0) return known(k.id);
    }
    return known(spec.kinds.at(-1)?.id ?? 'clear');
  };

  const playersIn = (instance: MapInstance): EntityId[] =>
    ctx
      .players()
      .filter((p) => p.online && world.instanceOf(p.entity) === instance)
      .map((p) => p.entity);

  const change = (instance: MapInstance, state: State, id: string | null): void => {
    if (state.id === id) return;
    state.id = id;
    ctx.notify(WeatherChanged, { id, instant: false }, playersIn(instance));
  };

  const stateOf = (instance: MapInstance): State => {
    const source = instance.map.meta.properties['weather'];
    let state = states.get(instance);
    if (state !== undefined && state.source === source) return state;
    const spec = specOf(instance);
    const id = spec === null ? null : typeof spec === 'string' ? known(spec) : roll(spec);
    const next =
      spec === null || typeof spec === 'string'
        ? Number.POSITIVE_INFINITY
        : world.tick + world.ticksFor(spec.changeEveryMs);
    if (state === undefined) {
      state = { id, next, source };
      states.set(instance, state);
    } else {
      state.source = source;
      state.next = next;
      change(instance, state, id);
    }
    return state;
  };

  ctx.system({
    id: 'weather:change',
    run: (instance) => {
      const state = stateOf(instance);
      if (world.tick < state.next) return;
      const spec = specOf(instance);
      if (spec === null || typeof spec === 'string') return;
      state.next = world.tick + world.ticksFor(spec.changeEveryMs);
      change(instance, state, roll(spec));
    },
  });
  ctx.onInstanceReleased((instance) => states.delete(instance));
  ctx.onPlayerArrive((instance, entity) =>
    ctx.notify(WeatherChanged, { id: stateOf(instance).id, instant: true }, [entity]),
  );

  const instanceOf = (map: string, key = 'shared'): MapInstance | undefined => world.instances.get(map as MapId, key);
  const api: WeatherApi = {
    current: (map, key) => {
      const instance = instanceOf(map, key);
      return instance === undefined ? null : stateOf(instance).id;
    },
    set: (id, map, key) => {
      const instance = instanceOf(map, key);
      if (instance === undefined || (id !== null && known(id) === null)) return false;
      change(instance, stateOf(instance), id);
      return true;
    },
  };

  ctx.command({
    name: 'weather:set',
    role: 'admin',
    usage: '[weather|clear] [map] [instance]',
    description: "Shows or sets an instance's weather (default: the start map) until its next change.",
    run: ([id, map = world.config.startMap, key = 'shared']) => {
      if (instanceOf(map, key) === undefined)
        return { ok: false, output: `No running instance '${key}' of map '${map}'.` };
      if (id === undefined) return { ok: true, output: `${map}#${key}: ${api.current(map, key) ?? 'clear'}` };
      if (!api.set(id === 'clear' ? null : id, map, key))
        return { ok: false, output: `Unknown weather '${id}'. Known: clear, ${[...kinds.keys()].join(', ')}.` };
      return { ok: true, output: `${map}#${key}: ${id}` };
    },
  });

  return api;
});
