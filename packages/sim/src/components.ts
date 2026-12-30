import { z } from 'zod';

/** Who a component replicates to. */
export type Sync = 'none' | 'owner' | 'observers';

/** A registered component type. Values are plain, serializable and replaced whole. */
export interface ComponentDef<S extends z.ZodType = z.ZodType> {
  readonly id: string;
  readonly schema: S;
  readonly version: number;
  readonly persist: boolean;
  readonly sync: Sync;
  /**
   * Upgrades data saved under an older `version` to the current shape; the
   * result is checked against `schema`. Persisted components need it once
   * their version passes the one saved data was written with.
   */
  readonly migrate?: (data: unknown, fromVersion: number) => unknown;
  /**
   * What players other than the owner receive when `sync` is `observers`;
   * default the whole value. Use it to keep large or private fields off the
   * wire. The result must still match `schema`.
   */
  observerView?(value: z.output<S>): z.output<S>;
}

/** The value type of a component definition. */
export type ComponentValue<C extends ComponentDef> = z.output<C['schema']>;

/** Declares a component type. */
export function defineComponent<S extends z.ZodType>(def: ComponentDef<S>): ComponentDef<S> {
  return def;
}

/** A direction to face or step in. Diagonals are used only with `allowDiagonal`. */
export const DirectionSchema = z.enum([
  'north',
  'east',
  'south',
  'west',
  'northeast',
  'southeast',
  'southwest',
  'northwest',
]);
export type Direction = z.output<typeof DirectionSchema>;

/** A tile on a floor that is known otherwise. */
export const PointSchema = z.strictObject({ x: z.number().int(), y: z.number().int() });
export type Point = z.output<typeof PointSchema>;

/** A tile on a floor. */
export const FloorPointSchema = z.strictObject({ x: z.number().int(), y: z.number().int(), floor: z.number().int() });
export type FloorPoint = z.output<typeof FloorPointSchema>;

/** Where an entity stands. It occupies exactly this tile. */
export const Position = defineComponent({
  id: 'core:position',
  schema: z.strictObject({
    x: z.number().int(),
    y: z.number().int(),
    floor: z.number().int(),
    facing: DirectionSchema,
  }),
  version: 1,
  persist: true,
  sync: 'observers',
});

/** A step in progress on the entity's floor: it stands on `from` and has reserved `to` until `startTick + ticks`. */
export const StepSchema = z.strictObject({
  from: PointSchema,
  to: PointSchema,
  startTick: z.number().int(),
  ticks: z.number().int().positive(),
});
export type Step = z.output<typeof StepSchema>;

/** Grid-step movement state. `path` is the remaining tiles after the current step, on any floor (stairs). */
export const Movement = defineComponent({
  id: 'core:movement',
  schema: z.strictObject({
    speedMs: z.number().int().positive(),
    path: z.array(FloorPointSchema),
    step: StepSchema.nullable(),
  }),
  version: 2,
  persist: false,
  sync: 'observers',
  // Others draw the step in progress; only the owner needs the rest of the path.
  observerView: (m) => (m.path.length === 0 ? m : { speedMs: m.speedMs, path: [], step: m.step }),
});

/** How an entity looks: its sprite and the animation that plays. */
export const Sprite = defineComponent({
  id: 'core:sprite',
  schema: z.strictObject({ spriteId: z.string(), animation: z.string() }),
  version: 1,
  persist: true,
  sync: 'observers',
});

/** What this entity blocks for others. */
export const Blocker = defineComponent({
  id: 'core:blocker',
  schema: z.strictObject({ movement: z.boolean(), sight: z.boolean() }),
  version: 1,
  persist: true,
  sync: 'none',
});

/** An entity's name, shown as its name tag. */
export const Name = defineComponent({
  id: 'core:name',
  schema: z.strictObject({ name: z.string() }),
  version: 1,
  persist: true,
  sync: 'observers',
});

/** Marks an entity driven by a player session. */
export const PlayerControlled = defineComponent({
  id: 'core:player',
  schema: z.strictObject({ characterId: z.string() }),
  version: 1,
  persist: false,
  sync: 'owner',
});

/** An entity with a lifetime (projectiles, effects): removed after `expiresAt`, never saved. */
export const Transient = defineComponent({
  id: 'core:transient',
  schema: z.strictObject({ expiresAt: z.number().int() }),
  version: 1,
  persist: false,
  sync: 'none',
});

/** Marks an entity that is never saved with its instance (NPCs, which their spawners make again). */
export const Unsaved = defineComponent({
  id: 'core:unsaved',
  schema: z.strictObject({}),
  version: 1,
  persist: false,
  sync: 'none',
});

/** Every core component, keyed by ID. */
export const CORE_COMPONENTS: readonly ComponentDef[] = [
  Unsaved,
  Position,
  Movement,
  Sprite,
  Blocker,
  Name,
  PlayerControlled,
  Transient,
];

/** Component types by ID: the core ones plus any a game or module registers. */
export class ComponentRegistry {
  private readonly defs = new Map<string, ComponentDef>();

  constructor(defs: readonly ComponentDef[] = CORE_COMPONENTS) {
    for (const def of defs) this.register(def);
  }

  /** Adds a component type; registering the same definition twice is a no-op, a different one with the same ID throws. */
  register(def: ComponentDef): void {
    const existing = this.defs.get(def.id);
    if (existing !== undefined && existing !== def) throw new Error(`Component ${def.id} is already registered.`);
    this.defs.set(def.id, def);
  }

  get(id: string): ComponentDef | undefined {
    return this.defs.get(id);
  }

  list(): ComponentDef[] {
    return [...this.defs.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }
}
