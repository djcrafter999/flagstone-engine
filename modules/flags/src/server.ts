import type { EntityId } from '@flagstone-engine/schema';
import { defineServer } from '@flagstone-engine/server';
import { FLAG_NAME, FlagChanged, Flags, type FlagsApi, flagsModule } from './shared.ts';

/** The flags module's server part (Node): list it in `modules` in flagstone.config.ts. */
export const flags = defineServer(flagsModule, (ctx): FlagsApi => {
  const { config, world } = ctx;

  const valuesOf = (entity: EntityId): Readonly<Record<string, number>> | undefined => {
    const instance = world.instanceOf(entity);
    if (instance === undefined || !instance.entities.exists(entity)) return undefined;
    return instance.entities.get(entity, Flags)?.values ?? {};
  };

  const get = (entity: EntityId, flag: string): number => valuesOf(entity)?.[flag] ?? 0;

  const set = (entity: EntityId, flag: string, value: number | boolean = true): boolean => {
    const instance = world.instanceOf(entity);
    const values = valuesOf(entity);
    const n = typeof value === 'boolean' ? (value ? 1 : 0) : value;
    if (instance === undefined || values === undefined || !FLAG_NAME.test(flag) || !Number.isFinite(n)) return false;
    const previous = values[flag] ?? 0;
    if (previous === n) return true;
    const next = { ...values };
    if (n === 0) delete next[flag];
    else {
      if (!(flag in next) && Object.keys(next).length >= config.maxFlags) return false;
      next[flag] = n;
    }
    instance.entities.set(entity, Flags, { values: next });
    instance.events.emit(FlagChanged, { entity, flag, value: n, previous });
    return true;
  };

  const api: FlagsApi = {
    config,
    get,
    is: (entity, flag) => get(entity, flag) !== 0,
    set,
    add: (entity, flag, by = 1) => {
      const value = get(entity, flag) + by;
      return set(entity, flag, value) ? value : Number.NaN;
    },
    clear: (entity, flag) => {
      set(entity, flag, 0);
    },
    all: (entity, prefix = '') => {
      const out: Record<string, number> = {};
      for (const [k, v] of Object.entries(valuesOf(entity) ?? {})) if (k.startsWith(prefix)) out[k] = v;
      return out;
    },
  };

  const playerEntity = (name: string): EntityId | undefined => ctx.findPlayer(name)?.entity;
  ctx.command({
    name: 'flags:show',
    role: 'moderator',
    usage: '<player> [prefix]',
    description: "Lists a character's flags.",
    run: ([who = '', prefix = '']) => {
      const entity = playerEntity(who);
      if (entity === undefined) return { ok: false, output: `No player '${who}' in the world.` };
      const list = Object.entries(api.all(entity, prefix));
      return { ok: true, output: list.length === 0 ? '(no flags)' : list.map(([k, v]) => `${k} = ${v}`).join('\n') };
    },
  });
  ctx.command({
    name: 'flags:set',
    role: 'admin',
    usage: '<player> <flag> [value]',
    description: 'Sets a flag on a character (value 0 clears it; default 1).',
    run: ([who = '', flag = '', value = '1']) => {
      const entity = playerEntity(who);
      if (entity === undefined) return { ok: false, output: `No player '${who}' in the world.` };
      const n = Number(value);
      if (!set(entity, flag, n))
        return { ok: false, output: `Could not set '${flag}': use lowercase letters, digits, _ . : - and a number.` };
      return { ok: true, output: `${flag} = ${n}` };
    },
  });

  return api;
});
