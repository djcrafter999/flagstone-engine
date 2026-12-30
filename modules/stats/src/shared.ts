import type { EntityId } from '@flagstone-engine/schema';
import { defineComponent, defineEvent, defineModule } from '@flagstone-engine/sim';
import { z } from 'zod';

const name = z.string().regex(/^[a-z][a-z0-9_]*$/, 'Use lowercase letters, digits and _.');
const fn = <T extends (...args: never[]) => unknown>(what: string) =>
  z.custom<T>((v) => typeof v === 'function', { message: `Expected a function (${what}).` });

/** A pool such as health or mana: its maximum grows with level and attributes. */
export const ResourceConfigSchema = z.strictObject({
  /** Maximum at level 1 before attributes. */
  base: z.number().min(0).describe('Maximum at level 1 before attributes.'),
  /** Added to the maximum per level. */
  perLevel: z.number().min(0).default(0).describe('Added to the maximum per level.'),
  /** Maximum added per point of an attribute, e.g. `{ stamina: 5 }`. */
  from: z
    .record(name, z.number())
    .default({})
    .describe('Maximum added per point of an attribute, e.g. `{ stamina: 5 }`.'),
  /** Points regained per second while below the maximum. */
  regenPerSecond: z.number().min(0).default(0).describe('Points regained per second while below the maximum.'),
  /** Whether a resource at 0 regenerates (false for health: the dead stay dead). */
  regenWhenEmpty: z
    .boolean()
    .default(false)
    .describe('Whether a resource at 0 regenerates (false for health: the dead stay dead).'),
  /** Shown to other players (health bars over heads). */
  public: z.boolean().default(false).describe('Shown to other players (health bars over heads).'),
  /** Bar colour. */
  color: z.string().default('#4caf50').describe('Bar colour.'),
});

/** A number computed from attributes and level, e.g. attack power. */
export const DerivedConfigSchema = z.strictObject({
  /** Value at level 1 before attributes. */
  base: z.number().default(0).describe('Value at level 1 before attributes.'),
  /** Added per level. */
  perLevel: z.number().default(0).describe('Added per level.'),
  from: z.record(name, z.number()).default({}),
});

/** XP needed to go from `level` to `level + 1` (the replaceable curve). */
export type XpCurve = (level: number) => number;

/** Default XP curve: 100 x level^1.5, rounded. */
export const defaultXpCurve: XpCurve = (level) => Math.round(100 * level ** 1.5);

/** The stats module's config: the second element of its `modules` entry. */
export const StatsConfigSchema = z
  .strictObject({
    /** Attribute names. */
    attributes: z
      .array(name)
      .min(1)
      .default(['strength', 'agility', 'intellect', 'stamina'])
      .describe('Attribute names.'),
    /** Starting value of every attribute (new characters, and NPCs unless they say otherwise). */
    startAttribute: z
      .number()
      .int()
      .min(0)
      .default(5)
      .describe('Starting value of every attribute (new characters, and NPCs unless they say otherwise).'),
    /** Points each attribute gains per level up. */
    attributesPerLevel: z
      .record(name, z.number().int().min(0))
      .default({})
      .describe('Points each attribute gains per level up.'),
    /** Default gain for attributes not in `attributesPerLevel`. */
    attributePerLevel: z
      .number()
      .int()
      .min(0)
      .default(1)
      .describe('Default gain for attributes not in `attributesPerLevel`.'),
    /** Resources such as health and mana: name -> { base, perLevel, from, regenPerSecond, public, color }. */
    resources: z
      .record(name, ResourceConfigSchema)
      .default({
        health: ResourceConfigSchema.parse({
          base: 40,
          perLevel: 10,
          from: { stamina: 4 },
          regenPerSecond: 1,
          public: true,
          color: '#e04848',
        }),
        mana: ResourceConfigSchema.parse({
          base: 20,
          perLevel: 5,
          from: { intellect: 3 },
          regenPerSecond: 1,
          regenWhenEmpty: true,
          color: '#4a7be0',
        }),
      })
      .describe('Resources such as health and mana: name -> { base, perLevel, from, regenPerSecond, public, color }.'),
    /** Derived stats such as attack and defense: name -> { base, perLevel, from }. */
    derived: z
      .record(name, DerivedConfigSchema)
      .default({
        attack: DerivedConfigSchema.parse({ base: 2, from: { strength: 1 } }),
        defense: DerivedConfigSchema.parse({ from: { stamina: 0.5, agility: 0.5 } }),
      })
      .describe('Derived stats such as attack and defense: name -> { base, perLevel, from }.'),
    /** Highest level. */
    maxLevel: z.number().int().min(1).default(50).describe('Highest level.'),
    /**
     * Whether players see levels and XP. With false the engine's frames and
     * windows leave them out and a level-up shows nothing; levels still count.
     */
    showLevel: z
      .boolean()
      .default(true)
      .describe(
        "Whether players see levels and XP. With false the engine's frames and windows leave them out and a level-up shows nothing; levels still count.",
      ),
    /** XP needed to go from `level` to the next (a function; default round(100 * level^1.5)). */
    xpCurve: fn<XpCurve>('level => xp to next level')
      .default(() => defaultXpCurve)
      .describe('XP needed to go from `level` to the next (a function; default round(100 * level^1.5)).'),
  })
  .superRefine((c, ctx) => {
    const seen = new Map<string, string>();
    const claim = (n: string, what: string, path: (string | number)[]): void => {
      const other = seen.get(n);
      if (other !== undefined)
        ctx.addIssue({ code: 'custom', path, message: `'${n}' is both ${other} and ${what}; names must differ.` });
      seen.set(n, what);
    };
    c.attributes.forEach((a, i) => {
      claim(a, 'an attribute', ['attributes', i]);
    });
    for (const r of Object.keys(c.resources)) claim(r, 'a resource', ['resources', r]);
    for (const d of Object.keys(c.derived)) claim(d, 'a derived stat', ['derived', d]);
    const check = (from: Record<string, number>, path: (string | number)[]): void => {
      for (const a of Object.keys(from))
        if (!c.attributes.includes(a))
          ctx.addIssue({ code: 'custom', path: [...path, a], message: `'${a}' is not one of the attributes.` });
    };
    for (const [r, def] of Object.entries(c.resources)) check(def.from, ['resources', r, 'from']);
    for (const [d, def] of Object.entries(c.derived)) check(def.from, ['derived', d, 'from']);
    check(c.attributesPerLevel, ['attributesPerLevel']);
  });
export type StatsConfig = z.output<typeof StatsConfigSchema>;

/** A character's or NPC's own numbers. Saved; sent to its owner. */
export const Stats = defineComponent({
  id: 'stats:stats',
  schema: z.strictObject({
    level: z.number().int().min(1),
    xp: z.number().int().min(0),
    /** Attribute values before modifiers. */
    attributes: z.record(z.string(), z.number()).describe('Attribute values before modifiers.'),
    /** Current resource values; maxima are computed. */
    resources: z.record(z.string(), z.number()).describe('Current resource values; maxima are computed.'),
  }),
  version: 1,
  persist: true,
  sync: 'owner',
});

/** What everyone nearby sees: level and the public resources (health bars). */
export const Vitals = defineComponent({
  id: 'stats:vitals',
  schema: z.strictObject({
    level: z.number().int(),
    bars: z.record(z.string(), z.strictObject({ current: z.number(), max: z.number(), color: z.string() })),
  }),
  version: 1,
  persist: false,
  sync: 'observers',
});

/** A change to a stat that lasts until its source removes it, or until a tick. */
export const ModifierSchema = z.strictObject({
  /** Who added it, e.g. `inventory:equip` or `skills:battle_shout`; removal is by source. */
  source: z.string().describe('Who added it, e.g. `inventory:equip` or `skills:battle_shout`; removal is by source.'),
  /** An attribute, a derived stat or a resource (its maximum). */
  target: z.string().describe('An attribute, a derived stat or a resource (its maximum).'),
  add: z.number().default(0),
  /** Fraction added on top: 0.1 = +10 %. */
  mul: z.number().default(0).describe('Fraction added on top: 0.1 = +10 %.'),
  /** Tick it ends at; absent = until removed. */
  until: z.number().int().optional().describe('Tick it ends at; absent = until removed.'),
});
export type Modifier = z.output<typeof ModifierSchema>;
/** A modifier as `addModifier` takes it: `add` and `mul` may be left out. */
export type ModifierInput = z.input<typeof ModifierSchema>;

/**
 * Active modifiers. Not saved: their owners add them again (equipment when
 * a character enters, buffs when cast).
 */
export const Modifiers = defineComponent({
  id: 'stats:modifiers',
  schema: z.strictObject({ list: z.array(ModifierSchema) }),
  version: 1,
  persist: false,
  sync: 'owner',
});

/** An entity's resource, such as health, changed by `delta` to `current`. */
export const ResourceChanged = defineEvent({
  name: 'stats:resourceChanged',
  schema: z.strictObject({
    entity: z.number(),
    resource: z.string(),
    current: z.number(),
    max: z.number(),
    delta: z.number(),
  }),
  broadcast: false,
});
/** A resource reached 0 (health: combat decides what dying means). */
export const Depleted = defineEvent({
  name: 'stats:depleted',
  schema: z.strictObject({ entity: z.number(), resource: z.string() }),
  broadcast: false,
});
/** An entity gained `amount` XP. `level` and `xp` are its level and progress afterwards. */
export const XpGained = defineEvent({
  name: 'stats:xpGained',
  schema: z.strictObject({ entity: z.number(), amount: z.number(), xp: z.number(), level: z.number() }),
  broadcast: true,
});
/**
 * An entity reached a level. Emitted once per level, before the stats are saved, so take the level
 * from the event.
 */
export const LeveledUp = defineEvent({
  name: 'stats:leveledUp',
  schema: z.strictObject({ entity: z.number(), level: z.number() }),
  broadcast: true,
});

/** The stats module's definition, shared by its server and browser parts. */
export const statsModule = defineModule({
  id: 'stats',
  version: '0.1.0',
  configSchema: StatsConfigSchema,
  components: { Stats, Vitals, Modifiers },
  events: { ResourceChanged, Depleted, XpGained, LeveledUp },
});

/** Initial numbers for `init` (NPCs, scripts); omitted values use the config. */
export interface StatsInit {
  readonly level?: number;
  readonly attributes?: Readonly<Record<string, number>>;
  /** Extra maximum per resource, e.g. a boss with `{ health: 200 }`. */
  readonly bonus?: Readonly<Record<string, number>>;
}

/** The stats module's public server API: `ctx.use('stats')`. Entities are found in whatever instance they are. */
export interface StatsApi {
  readonly config: StatsConfig;
  /** Gives an entity stats (full resources) unless it has them. */
  init(entity: EntityId, init?: StatsInit): void;
  has(entity: EntityId): boolean;
  level(entity: EntityId): number;
  /** XP gathered towards the next level. */
  xp(entity: EntityId): number;
  /** An attribute, derived stat or resource maximum, with modifiers. */
  value(entity: EntityId, name: string): number;
  resource(entity: EntityId, name: string): { current: number; max: number } | undefined;
  /** Changes a resource by `delta`, clamped to 0..max; returns the change applied. */
  change(entity: EntityId, resource: string, delta: number): number;
  /** Sets a resource (clamped). */
  set(entity: EntityId, resource: string, value: number): void;
  heal(entity: EntityId, amount: number): number;
  /** Refills every resource. */
  restore(entity: EntityId): void;
  addXp(entity: EntityId, amount: number): void;
  xpToNext(level: number): number;
  addModifier(entity: EntityId, modifier: ModifierInput & { durationMs?: number }): void;
  removeModifiers(entity: EntityId, source: string): void;
  /** Stops regeneration while `blocked` says so (combat: in combat). */
  blockRegen(blocked: (entity: EntityId, resource: string) => boolean): void;
}

declare module '@flagstone-engine/sim' {
  interface ModuleApis {
    stats: StatsApi;
  }
}
