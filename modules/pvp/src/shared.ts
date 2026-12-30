import type { EntityId } from '@flagstone-engine/schema';
import { defineComponent, defineEvent, defineIntent, defineModule } from '@flagstone-engine/sim';
import { z } from 'zod';

/** `off`: no PvP; `duel`: only between players who agreed to a duel; `on`: open PvP. */
export const PvpModeSchema = z.enum(['off', 'duel', 'on']);
export type PvpMode = z.output<typeof PvpModeSchema>;

/** The pvp module's config: the second element of its `modules` entry. */
export const PvpConfigSchema = z.strictObject({
  /** Mode of maps not listed in `maps` (outside zones). */
  mode: PvpModeSchema.default('duel').describe('Mode of maps not listed in `maps` (outside zones).'),
  /** Mode per map ID, e.g. `{ "mygame:arena": "on" }`. */
  maps: z.record(z.string(), PvpModeSchema).default({}).describe('Mode per map ID, e.g. `{ "mygame:arena": "on" }`.'),
  /** Party members never hurt each other outside duels (with the parties module). */
  protectParty: z
    .boolean()
    .default(true)
    .describe('Party members never hurt each other outside duels (with the parties module).'),
  /** Guild members never hurt each other outside duels (with the guilds module). */
  protectGuild: z
    .boolean()
    .default(true)
    .describe('Guild members never hurt each other outside duels (with the guilds module).'),
  /** A player killed by a player (not in a duel) drops this share of their currency, owned by the killer. */
  dropCurrency: z
    .number()
    .min(0)
    .max(1)
    .default(0)
    .describe('A player killed by a player (not in a duel) drops this share of their currency, owned by the killer.'),
  duel: z
    .strictObject({
      /** How long a challenge waits for an answer. */
      requestMs: z.number().int().min(1000).default(30_000),
      /** Tiles (any direction) to challenge from; a duel ends when the two are farther apart than twice this. */
      range: z.number().int().min(1).default(5),
      /** A duel ends after this long. */
      maxMs: z.number().int().min(10_000).default(180_000),
    })
    .prefault({})
    .describe(
      'Duels: challenge range and timeout; a duel ends at a death, at twice the range apart, or after `maxMs`.',
    ),
});
export type PvpConfig = z.output<typeof PvpConfigSchema>;

/** A `pvp_zone` on a map: the rectangle from (x, y), `width` by `height` tiles, on every floor, has its own mode. */
export const ZoneSchema = z.strictObject({
  mode: PvpModeSchema,
  width: z.number().int().min(1).default(1),
  height: z.number().int().min(1).default(1),
});

/** A player's PvP standing: the mode where they stand and their duel. Others see it. */
export const PvpStatus = defineComponent({
  id: 'pvp:status',
  schema: z.strictObject({ mode: PvpModeSchema, duel: z.number().nullable() }),
  version: 1,
  persist: false,
  sync: 'observers',
});

/** Challenge this player to a duel. */
export const ChallengeIntent = defineIntent({
  name: 'pvp:challenge',
  schema: z.strictObject({ entity: z.number().int() }),
});
/** Accept or decline the duel that this player asked for. */
export const AnswerIntent = defineIntent({
  name: 'pvp:answer',
  schema: z.strictObject({ entity: z.number().int(), accept: z.boolean() }),
});
/** Give up the current duel. */
export const YieldIntent = defineIntent({ name: 'pvp:yield', schema: z.strictObject({}) });

/** Sent to the challenged player's client. */
export const DuelChallenged = defineEvent({
  name: 'pvp:challenged',
  schema: z.strictObject({ from: z.number(), name: z.string(), to: z.number() }),
  broadcast: false,
});
/** A duel started: `a` challenged `b`. */
export const DuelStarted = defineEvent({
  name: 'pvp:duelStarted',
  schema: z.strictObject({ a: z.number(), b: z.number() }),
  broadcast: true,
});
/** A duel ended between `a` and `b`, and why. */
export const DuelEnded = defineEvent({
  name: 'pvp:duelEnded',
  schema: z.strictObject({
    a: z.number(),
    b: z.number(),
    /** null: nobody won (distance, time, logout, yield without a winner). */
    winner: z.number().nullable(),
    reason: z.enum(['death', 'yield', 'distance', 'time', 'left']),
  }),
  broadcast: true,
});
/** A player killed a player outside a duel. */
export const PlayerKilled = defineEvent({
  name: 'pvp:playerKilled',
  schema: z.strictObject({ killer: z.number(), victim: z.number(), dropped: z.number() }),
  broadcast: false,
});

/** The pvp module's definition, shared by its server and browser parts. */
export const pvpModule = defineModule({
  id: 'pvp',
  version: '0.1.0',
  dependsOn: ['combat'],
  optionalDependsOn: ['parties', 'guilds', 'inventory'],
  configSchema: PvpConfigSchema,
  components: { PvpStatus },
  entityTypes: { pvp_zone: ZoneSchema },
  intents: { ChallengeIntent, AnswerIntent, YieldIntent },
  events: { DuelChallenged, DuelStarted, DuelEnded, PlayerKilled },
});

/** What a duel call answers. `code` says why it was refused, such as `too_far`. */
export type PvpResult = { ok: true } | { ok: false; code: string };

/** The pvp module's public server API: `ctx.use('pvp')`. */
export interface PvpApi {
  readonly config: PvpConfig;
  /** The mode where an entity stands (zone, else map, else default). */
  modeAt(entity: EntityId): PvpMode;
  /** Whether `attacker` may hurt `target` now (both players). */
  allowed(attacker: EntityId, target: EntityId): boolean;
  /** The player's duel opponent, if dueling. */
  duelOf(player: EntityId): EntityId | undefined;
  challenge(from: EntityId, to: EntityId): PvpResult;
  answer(player: EntityId, from: EntityId, accept: boolean): PvpResult;
  /** Ends a duel, the other player winning. */
  yieldDuel(player: EntityId): PvpResult;
}

declare module '@flagstone-engine/sim' {
  interface ModuleApis {
    pvp: PvpApi;
  }
}
