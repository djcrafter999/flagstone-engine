import { type EntityId, MapIdSchema } from '@flagstone-engine/schema';
import { defineComponent, defineEvent, defineIntent, defineModule, type Rng } from '@flagstone-engine/sim';
import { z } from 'zod';

/** What the damage formula sees. */
export interface DamageInput {
  readonly attacker: EntityId;
  readonly target: EntityId;
  /** The attacker's `attack` stat (0 without one). */
  readonly attack: number;
  /** The target's `defense` stat. */
  readonly defense: number;
  readonly rng: Rng;
}
/** Damage of one basic attack: the config's `damage`. */
export type DamageFormula = (input: DamageInput) => number;

/** Default: attack minus half the defense, plus 0-2, at least 1. */
export const defaultDamage: DamageFormula = ({ attack, defense, rng }) =>
  Math.max(1, Math.round(attack - defense / 2) + rng.int(0, 2));

/** The combat module's config: the second element of its `modules` entry. */
export const CombatConfigSchema = z.strictObject({
  /** Time between basic attacks, unless an attacker has its own. */
  swingMs: z
    .number()
    .int()
    .min(100)
    .default(1500)
    .describe('Time between basic attacks, unless an attacker has its own.'),
  /** Reach of a basic attack in tiles (1 = melee, adjacent incl. diagonals). */
  range: z
    .number()
    .int()
    .min(1)
    .max(20)
    .default(1)
    .describe('Reach of a basic attack in tiles (1 = melee, adjacent incl. diagonals).'),
  /** How long after the last hit (dealt or taken) an entity stays in combat. */
  combatMs: z
    .number()
    .int()
    .min(0)
    .default(6000)
    .describe('How long after the last hit (dealt or taken) an entity stays in combat.'),
  /** Health regenerates in combat. */
  regenInCombat: z.boolean().default(false).describe('Health regenerates in combat.'),
  /** Damage formula ({ attacker, target, attack, defense, rng }) => number; default max(1, attack - defense / 2 + 0..2). */
  damage: z
    .custom<DamageFormula>((v) => typeof v === 'function', { message: 'Expected a function (damage formula).' })
    .default(() => defaultDamage)
    .describe(
      'Damage formula ({ attacker, target, attack, defense, rng }) => number; default max(1, attack - defense / 2 + 0..2).',
    ),
  /** Where and how the dead come back: { delayMs, map?, x?, y?, floor, restore, resources }. */
  respawn: z
    .strictObject({
      /** Time from death to respawn. */
      delayMs: z.number().int().min(0).default(3000).describe('Time from death to respawn.'),
      /** Where dead players come back; default the game's start position. */
      map: MapIdSchema.optional().describe("Where dead players come back; default the game's start position."),
      x: z.number().int().min(0).optional(),
      y: z.number().int().min(0).optional(),
      floor: z.number().int().default(0),
      /** Share of each resource restored on respawn (0..1). */
      restore: z.number().min(0).max(1).default(1).describe('Share of each resource restored on respawn (0..1).'),
      /** Per resource, instead of `restore`: a share (0..1), or `keep` to leave it as it is, e.g. `{ hunger: 'keep' }`. */
      resources: z
        .record(z.string(), z.union([z.number().min(0).max(1), z.literal('keep')]))
        .refine((r) => r['health'] !== 'keep', {
          path: ['health'],
          message: "Health cannot be kept: a dead player has none. Use a share, e.g. 0.5, or leave it to 'restore'.",
        })
        .default({})
        .describe(
          "Per resource, instead of `restore`: a share (0..1), or `keep` to leave it as it is, e.g. `{ hunger: 'keep' }`.",
        ),
    })
    .prefault({}),
  /** Intent name prefixes the dead may still send. */
  deadMayUse: z.array(z.string()).default(['chat:']).describe('Intent name prefixes the dead may still send.'),
});
export type CombatConfig = z.output<typeof CombatConfigSchema>;

/** Whom an entity attacks. Sent to its owner (target frame). */
export const Target = defineComponent({
  id: 'combat:target',
  schema: z.strictObject({ entity: z.number().int().positive().nullable() }),
  version: 1,
  persist: false,
  sync: 'owner',
});

/** An entity that can make basic attacks; `range` and `swingMs` override the config. */
export const Attacker = defineComponent({
  id: 'combat:attacker',
  schema: z.strictObject({
    range: z.number().int().min(1).optional(),
    swingMs: z.number().int().min(100).optional(),
    /** Tick of the next possible swing. */
    ready: z.number().int().min(0).describe('Tick of the next possible swing.'),
  }),
  version: 1,
  persist: false,
  sync: 'none',
});

/** In combat or dead, for everyone nearby. */
export const CombatState = defineComponent({
  id: 'combat:state',
  schema: z.strictObject({ inCombat: z.boolean(), dead: z.boolean() }),
  version: 1,
  persist: false,
  sync: 'observers',
});

/** Attack this entity, or null to stop attacking. */
export const TargetIntent = defineIntent({
  name: 'combat:target',
  schema: z.strictObject({ entity: z.number().int().positive().nullable() }),
});

/**
 * A basic attack or a skill hit. `damage` is what the target lost. Damage without a caster names
 * the target as `attacker`.
 */
export const Hit = defineEvent({
  name: 'combat:hit',
  schema: z.strictObject({ attacker: z.number(), target: z.number(), damage: z.number(), ranged: z.boolean() }),
  broadcast: true,
});
/** An entity died, at the tile it stood on. */
export const Died = defineEvent({
  name: 'combat:died',
  schema: z.strictObject({
    entity: z.number(),
    /** Who dealt the last blow, if anyone. */
    killer: z.number().nullable().describe('Who dealt the last blow, if anyone.'),
    /** Everyone who damaged it, most damage first. */
    attackers: z.array(z.number()).describe('Everyone who damaged it, most damage first.'),
    x: z.number(),
    y: z.number(),
    floor: z.number(),
  }),
  broadcast: true,
});
/** A dead player comes back to life. Emitted on the map they died on, before they are moved. */
export const Respawned = defineEvent({
  name: 'combat:respawned',
  schema: z.strictObject({ entity: z.number() }),
  broadcast: true,
});

/** The combat module's definition, shared by its server and browser parts. */
export const combatModule = defineModule({
  id: 'combat',
  version: '0.1.0',
  dependsOn: ['stats'],
  configSchema: CombatConfigSchema,
  components: { Target, Attacker, CombatState },
  intents: { TargetIntent },
  events: { Hit, Died, Respawned },
});

/** Decides whether `attacker` may attack `target`: false forbids, undefined has no opinion. */
export type AttackRule = (attacker: EntityId, target: EntityId) => boolean | undefined;

/** Where a player comes back to life. */
export interface RespawnPlace {
  /** Default: the map the player died on, in the same copy of it. */
  readonly map?: string;
  readonly x: number;
  readonly y: number;
  /** Default 0. */
  readonly floor?: number;
}

/** Picks the place where a dead player comes back; undefined has no opinion. */
export type RespawnRule = (entity: EntityId) => RespawnPlace | undefined;

/** The combat module's public server API: `ctx.use('combat')`. */
export interface CombatApi {
  readonly config: CombatConfig;
  /** Makes an entity able to attack (players are by default). */
  arm(entity: EntityId, options?: { range?: number; swingMs?: number }): void;
  /** Sets (or clears) what an entity attacks; false if not allowed. */
  setTarget(entity: EntityId, target: EntityId | null): boolean;
  target(entity: EntityId): EntityId | null;
  canAttack(attacker: EntityId, target: EntityId): boolean;
  /** Adds a rule (factions); every rule must allow an attack. */
  addRule(rule: AttackRule): void;
  /** Replaces the rule for players attacking players (default: never). The pvp module sets it. */
  pvpRule(rule: (attacker: EntityId, target: EntityId) => boolean): void;
  /** Deals damage as if `attacker` hit (scripts, skills later). Returns the damage done. */
  damage(attacker: EntityId | null, target: EntityId, amount: number): number;
  /**
   * Adds a rule that picks where a player comes back (a graveyard, a bed, a team's base). Rules are asked in the
   * order they were added, when the respawn timer ends and while the player still is where they died. The first place
   * wins; without one it is `respawn` in the config. A taken tile gives the nearest free one. A place that cannot be
   * used is logged, and the player goes to the config's place.
   */
  respawnAt(rule: RespawnRule): void;
  isDead(entity: EntityId): boolean;
  inCombat(entity: EntityId): boolean;
  /** Damage each attacker dealt to `entity`, most first (the threat table). */
  threat(entity: EntityId): readonly { attacker: EntityId; amount: number }[];
  /** Forgets an entity's threat table (an NPC going home). */
  clearThreat(entity: EntityId): void;
}

declare module '@flagstone-engine/sim' {
  interface ModuleApis {
    combat: CombatApi;
  }
}
