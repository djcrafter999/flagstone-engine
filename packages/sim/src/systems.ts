import type { MapInstance } from './instance.ts';

/** Runs every tick (or every `every` ticks) for each map instance. */
export interface SystemDef {
  readonly id: string;
  readonly before?: readonly string[];
  readonly after?: readonly string[];
  readonly every?: number;
  readonly run: (instance: MapInstance) => void;
}

/** Declares a system: code that runs every tick, or every `every` ticks, in each map instance. */
export function defineSystem(def: SystemDef): SystemDef {
  return def;
}

/**
 * Orders systems so every `before`/`after` constraint holds. Ties are broken
 * by ID so the order never depends on registration order.
 */
export function orderSystems(systems: readonly SystemDef[]): SystemDef[] {
  const byId = new Map(systems.map((s) => [s.id, s]));
  if (byId.size !== systems.length) throw new Error('Two systems share an ID.');
  const edges = new Map<string, Set<string>>(systems.map((s) => [s.id, new Set<string>()]));
  const addEdge = (from: string, to: string): void => {
    if (byId.has(from) && byId.has(to)) edges.get(from)?.add(to);
  };
  for (const s of systems) {
    for (const b of s.before ?? []) addEdge(s.id, b);
    for (const a of s.after ?? []) addEdge(a, s.id);
  }
  const indegree = new Map(systems.map((s) => [s.id, 0]));
  for (const targets of edges.values()) for (const t of targets) indegree.set(t, (indegree.get(t) ?? 0) + 1);
  const ready = [...indegree].filter(([, d]) => d === 0).map(([id]) => id);
  const out: SystemDef[] = [];
  while (ready.length > 0) {
    ready.sort();
    const id = ready.shift();
    if (id === undefined) break;
    const system = byId.get(id);
    if (system !== undefined) out.push(system);
    for (const t of edges.get(id) ?? []) {
      const d = (indegree.get(t) ?? 0) - 1;
      indegree.set(t, d);
      if (d === 0) ready.push(t);
    }
  }
  if (out.length !== systems.length) throw new Error('System order constraints form a cycle.');
  return out;
}
