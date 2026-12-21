import type { ComponentValue } from '@flagstone-engine/sim';
import type { Modifier, Stats, StatsConfig } from './shared.ts';

export type StatsValue = ComponentValue<typeof Stats>;

/** Pure number crunching over a config, shared by the server API, the browser part and tests. */
export function statsMathOf(config: StatsConfig) {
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
