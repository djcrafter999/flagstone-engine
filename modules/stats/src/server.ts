import type { EntityId } from '@flagstone-engine/schema';
import { defineServer } from '@flagstone-engine/server';
import { type ComponentValue, defineSystem, type MapInstance } from '@flagstone-engine/sim';
import {
  Depleted,
  LeveledUp,
  type Modifier,
  ModifierSchema,
  Modifiers,
  ResourceChanged,
  Stats,
  type StatsApi,
  type StatsConfig,
  type StatsInit,
  statsModule,
  Vitals,
  XpGained,
} from './shared.ts';

type StatsValue = ComponentValue<typeof Stats>;

/** Pure number crunching over a config, shared by the API and tests. */
export function statsMath(config: StatsConfig) {
  const perLevel = (attr: string): number => config.attributesPerLevel[attr] ?? config.attributePerLevel;
  const applied = (base: number, target: string, mods: readonly Modifier[]): number => {
    let add = 0;
    let mul = 0;
    for (const m of mods)
      if (m.target === target) {
        add += m.add;
        mul += m.mul;
      }
    return (base + add) * (1 + mul);
  };
  const attribute = (s: StatsValue, name: string, mods: readonly Modifier[]): number =>
    applied(s.attributes[name] ?? 0, name, mods);
  const fromAttributes = (s: StatsValue, from: Record<string, number>, mods: readonly Modifier[]): number =>
    Object.entries(from).reduce((sum, [a, k]) => sum + attribute(s, a, mods) * k, 0);
  const max = (s: StatsValue, resource: string, mods: readonly Modifier[], bonus = 0): number => {
    const def = config.resources[resource];
    if (def === undefined) return 0;
    const base = def.base + def.perLevel * (s.level - 1) + fromAttributes(s, def.from, mods) + bonus;
    return Math.max(0, Math.round(applied(base, resource, mods)));
  };
  const value = (s: StatsValue, name: string, mods: readonly Modifier[]): number => {
    if (config.attributes.includes(name)) return attribute(s, name, mods);
    if (name in config.resources) return max(s, name, mods);
    const def = config.derived[name];
    if (def === undefined) return applied(0, name, mods);
    return applied(def.base + def.perLevel * (s.level - 1) + fromAttributes(s, def.from, mods), name, mods);
  };
  return { perLevel, attribute, max, value };
}

/** The stats module's server part (Node): list it in `modules` in flagstone.config.ts. */
export const stats = defineServer(statsModule, (ctx): StatsApi => {
  const config = ctx.config;
  const math = statsMath(config);
  const world = ctx.world;
  /** Bonus maxima from `init` (NPCs), by entity. */
  const bonuses = new Map<EntityId, Record<string, number>>();
  const bonusOf = (entity: EntityId): Record<string, number> => bonuses.get(entity) ?? {};
  const regenBlockers: ((entity: EntityId, resource: string) => boolean)[] = [];

  const where = (entity: EntityId): { instance: MapInstance; s: StatsValue } | undefined => {
    const instance = world.instanceOf(entity);
    const s = instance?.entities.get(entity, Stats);
    return instance === undefined || s === undefined ? undefined : { instance, s };
  };
  const modsOf = (instance: MapInstance, entity: EntityId): Modifier[] =>
    instance.entities.get(entity, Modifiers)?.list ?? [];
  const maxOf = (instance: MapInstance, entity: EntityId, s: StatsValue, resource: string): number =>
    math.max(s, resource, modsOf(instance, entity), bonusOf(entity)[resource] ?? 0);

  /** Clamps resources to their maxima and refreshes what observers see. */
  const refresh = (instance: MapInstance, entity: EntityId): void => {
    const s = instance.entities.get(entity, Stats);
    if (s === undefined) return;
    let changed = false;
    const resources = { ...s.resources };
    const bars: Record<string, { current: number; max: number; color: string }> = {};
    for (const [r, def] of Object.entries(config.resources)) {
      const m = maxOf(instance, entity, s, r);
      const current = Math.min(resources[r] ?? m, m);
      if (current !== resources[r]) {
        resources[r] = current;
        changed = true;
      }
      if (def.public) bars[r] = { current, max: m, color: def.color };
    }
    if (changed) instance.entities.set(entity, Stats, { ...s, resources });
    const vitals = { level: s.level, bars };
    const old = instance.entities.get(entity, Vitals);
    if (old === undefined || JSON.stringify(old) !== JSON.stringify(vitals))
      instance.entities.set(entity, Vitals, vitals);
  };

  const init = (entity: EntityId, opts: StatsInit = {}): void => {
    const instance = world.instanceOf(entity);
    if (instance === undefined) return;
    if (opts.bonus !== undefined) bonuses.set(entity, { ...opts.bonus });
    if (instance.entities.has(entity, Stats)) {
      refresh(instance, entity);
      return;
    }
    const level = Math.min(config.maxLevel, Math.max(1, opts.level ?? 1));
    const attributes = Object.fromEntries(
      config.attributes.map((a) => [a, opts.attributes?.[a] ?? config.startAttribute + math.perLevel(a) * (level - 1)]),
    );
    const s: StatsValue = { level, xp: 0, attributes, resources: {} };
    const resources = Object.fromEntries(
      Object.keys(config.resources).map((r) => [r, math.max(s, r, [], opts.bonus?.[r] ?? 0)]),
    );
    instance.entities.set(entity, Stats, { ...s, resources });
    refresh(instance, entity);
  };

  const set = (entity: EntityId, resource: string, target: number): number => {
    const w = where(entity);
    if (w === undefined || !(resource in config.resources)) return 0;
    const { instance, s } = w;
    const max = maxOf(instance, entity, s, resource);
    const before = s.resources[resource] ?? 0;
    const after = Math.max(0, Math.min(max, Math.round(target)));
    if (after === before) return 0;
    instance.entities.set(entity, Stats, { ...s, resources: { ...s.resources, [resource]: after } });
    refresh(instance, entity);
    instance.events.emit(ResourceChanged, { entity, resource, current: after, max, delta: after - before });
    if (after === 0) instance.events.emit(Depleted, { entity, resource });
    return after - before;
  };

  const change = (entity: EntityId, resource: string, delta: number): number => {
    const w = where(entity);
    if (w === undefined) return 0;
    return set(entity, resource, (w.s.resources[resource] ?? 0) + delta);
  };

  const addXp = (entity: EntityId, amount: number): void => {
    const w = where(entity);
    if (w === undefined || amount <= 0) return;
    const { instance } = w;
    let s = w.s;
    let xp = s.xp + Math.round(amount);
    let level = s.level;
    const attributes = { ...s.attributes };
    let leveled = false;
    while (level < config.maxLevel && xp >= config.xpCurve(level)) {
      xp -= config.xpCurve(level);
      level++;
      leveled = true;
      for (const a of config.attributes) attributes[a] = (attributes[a] ?? 0) + math.perLevel(a);
      instance.events.emit(LeveledUp, { entity, level });
    }
    if (level >= config.maxLevel) xp = 0;
    s = { ...s, level, xp, attributes };
    if (leveled) {
      const mods = modsOf(instance, entity);
      s = {
        ...s,
        resources: Object.fromEntries(
          Object.keys(config.resources).map((r) => [r, math.max(s, r, mods, bonusOf(entity)[r] ?? 0)]),
        ),
      };
    }
    instance.entities.set(entity, Stats, s);
    refresh(instance, entity);
    instance.events.emit(XpGained, { entity, amount: Math.round(amount), xp, level });
  };

  const removeModifiers = (entity: EntityId, source: string): void => {
    const instance = world.instanceOf(entity);
    if (instance === undefined) return;
    const list = modsOf(instance, entity);
    const kept = list.filter((m) => m.source !== source);
    if (kept.length === list.length) return;
    instance.entities.set(entity, Modifiers, { list: kept });
    refresh(instance, entity);
  };

  // Regeneration once a second; modifiers that ran out are dropped every tick.
  const second = world.ticksFor(1000);
  ctx.system(
    defineSystem({
      id: 'stats:regen',
      every: second,
      run: (instance) => {
        for (const id of instance.entities.with(Stats)) {
          const s = instance.entities.get(id, Stats);
          if (s === undefined) continue;
          for (const [r, def] of Object.entries(config.resources)) {
            if (def.regenPerSecond <= 0) continue;
            const current = s.resources[r] ?? 0;
            if (current === 0 && !def.regenWhenEmpty) continue;
            if (regenBlockers.some((b) => b(id, r))) continue;
            if (current < maxOf(instance, id, s, r)) change(id, r, def.regenPerSecond);
          }
        }
      },
    }),
  );
  ctx.system(
    defineSystem({
      id: 'stats:expire',
      run: (instance) => {
        for (const id of instance.entities.with(Modifiers)) {
          const list = modsOf(instance, id);
          const kept = list.filter((m) => m.until === undefined || m.until > instance.tick);
          if (kept.length !== list.length) {
            instance.entities.set(id, Modifiers, { list: kept });
            refresh(instance, id);
          }
        }
      },
    }),
  );

  ctx.onPlayerEnter((_instance, entity) => init(entity));

  const target = (name: string) => {
    const p = ctx.findPlayer(name);
    return p === undefined || !api.has(p.entity) ? undefined : p;
  };
  ctx.command({
    name: 'stats:show',
    role: 'moderator',
    usage: '<player>',
    description: "Shows a character's level, XP, attributes and resources.",
    run: ([who = '']) => {
      const p = target(who);
      if (p === undefined) return { ok: false, output: `No playing character named '${who}' with stats.` };
      const w = where(p.entity);
      if (w === undefined) return { ok: false, output: 'Not in the world.' };
      const attrs = config.attributes.map((a) => `${a} ${api.value(p.entity, a)}`).join(', ');
      const res = Object.keys(config.resources)
        .map((r) => `${r} ${w.s.resources[r] ?? 0}/${maxOf(w.instance, p.entity, w.s, r)}`)
        .join(', ');
      return {
        ok: true,
        output: `${p.name}: level ${w.s.level}, xp ${w.s.xp}/${config.xpCurve(w.s.level)}; ${attrs}; ${res}`,
      };
    },
  });
  ctx.command({
    name: 'stats:xp',
    role: 'admin',
    usage: '<player> <amount>',
    description: 'Gives XP to a character.',
    run: ([who = '', amount = '']) => {
      const p = target(who);
      const n = Number(amount);
      if (p === undefined || !Number.isInteger(n) || n <= 0)
        return { ok: false, output: 'Usage: stats:xp <player> <positive whole number>' };
      api.addXp(p.entity, n);
      return { ok: true, output: `${p.name} is level ${api.level(p.entity)}.` };
    },
  });
  ctx.command({
    name: 'stats:set',
    role: 'admin',
    usage: '<player> <resource> <value>',
    description: "Sets a character's resource (health, mana...).",
    run: ([who = '', resource = '', value = '']) => {
      const p = target(who);
      const n = Number(value);
      if (p === undefined || !(resource in config.resources) || !Number.isFinite(n))
        return {
          ok: false,
          output: `Usage: stats:set <player> <${Object.keys(config.resources).join('|')}> <number>`,
        };
      api.set(p.entity, resource, n);
      return { ok: true, output: `${p.name} ${resource}: ${api.resource(p.entity, resource)?.current ?? 0}` };
    },
  });

  const api: StatsApi = {
    config,
    init,
    has: (entity) => where(entity) !== undefined,
    level: (entity) => where(entity)?.s.level ?? 0,
    xp: (entity) => where(entity)?.s.xp ?? 0,
    value: (entity, name) => {
      const w = where(entity);
      if (w === undefined) return 0;
      if (name in config.resources) return maxOf(w.instance, entity, w.s, name);
      return math.value(w.s, name, modsOf(w.instance, entity));
    },
    resource: (entity, name) => {
      const w = where(entity);
      if (w === undefined || !(name in config.resources)) return undefined;
      return { current: w.s.resources[name] ?? 0, max: maxOf(w.instance, entity, w.s, name) };
    },
    change,
    set: (entity, resource, value) => {
      set(entity, resource, value);
    },
    heal: (entity, amount) => change(entity, 'health', Math.abs(amount)),
    restore: (entity) => {
      const w = where(entity);
      if (w === undefined) return;
      for (const r of Object.keys(config.resources)) set(entity, r, maxOf(w.instance, entity, w.s, r));
    },
    addXp,
    xpToNext: (level) => config.xpCurve(level),
    addModifier: (entity, input) => {
      const instance = world.instanceOf(entity);
      if (instance === undefined) return;
      const { durationMs, ...rest } = input;
      const m = ModifierSchema.parse({
        ...rest,
        ...(durationMs === undefined ? {} : { until: instance.tick + world.ticksFor(durationMs) }),
      });
      instance.entities.set(entity, Modifiers, { list: [...modsOf(instance, entity), m] });
      refresh(instance, entity);
    },
    removeModifiers,
    blockRegen: (blocked) => {
      regenBlockers.push(blocked);
    },
  };
  return api;
});
