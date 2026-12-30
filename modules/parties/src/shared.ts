import type { EntityId } from '@flagstone-engine/schema';
import { defineComponent, defineEvent, defineIntent, defineModule } from '@flagstone-engine/sim';
import { z } from 'zod';

/** The parties module's config: the second element of its `modules` entry. */
export const PartiesConfigSchema = z.strictObject({
  /** Most members in one party. */
  maxSize: z.number().int().min(2).max(40).default(5).describe('Most members in one party.'),
  /** Members within this many tiles of a kill (same map) share its XP and loot. */
  shareRange: z
    .number()
    .int()
    .min(0)
    .default(12)
    .describe('Members within this many tiles of a kill (same map) share its XP and loot.'),
  /** `split`: the kill's XP divided evenly among members in range (at least 1 each); `full`: each gets all of it. */
  xp: z
    .enum(['split', 'full'])
    .default('split')
    .describe(
      "`split`: the kill's XP divided evenly among members in range (at least 1 each); `full`: each gets all of it.",
    ),
  /** `ffa`: every member in range owns the loot; `roundRobin`: one member in range at a time, in turn. */
  loot: z
    .enum(['ffa', 'roundRobin'])
    .default('ffa')
    .describe('`ffa`: every member in range owns the loot; `roundRobin`: one member in range at a time, in turn.'),
  /** How long an invitation waits for an answer. */
  inviteMs: z.number().int().min(1000).default(60_000).describe('How long an invitation waits for an answer.'),
});
export type PartiesConfig = z.output<typeof PartiesConfigSchema>;

const MemberSchema = z.strictObject({
  entity: z.number(),
  name: z.string(),
  level: z.number(),
  health: z.number(),
  maxHealth: z.number(),
  /** On the same map as you. */
  near: z.boolean(),
});
/** A party member as the frames and the party window show them. */
export type PartyMember = z.output<typeof MemberSchema>;

const PartyViewSchema = z.strictObject({
  id: z.number(),
  leader: z.number(),
  members: z.array(MemberSchema),
  loot: z.enum(['ffa', 'roundRobin']),
});
/** The party as its members see it: `leader` and `members` are entity IDs with their data. */
export type PartyView = z.output<typeof PartyViewSchema>;

/** The player's party for the frames (null: none). Sent to its owner. */
export const PartyFrame = defineComponent({
  id: 'parties:party',
  schema: PartyViewSchema.nullable(),
  version: 1,
  persist: false,
  sync: 'owner',
});

/** Invite a player by character name (anywhere in the world). */
export const InviteIntent = defineIntent({
  name: 'parties:invite',
  schema: z.strictObject({ name: z.string().min(1).max(40) }),
});
/** Answer an invitation from `entity`. */
export const AnswerIntent = defineIntent({
  name: 'parties:answer',
  schema: z.strictObject({ entity: z.number().int(), accept: z.boolean() }),
});
/** Leave your party. */
export const LeaveIntent = defineIntent({ name: 'parties:leave', schema: z.strictObject({}) });
/** Leader only. */
export const KickIntent = defineIntent({ name: 'parties:kick', schema: z.strictObject({ entity: z.number().int() }) });
/** Leader only: hand the lead to a member. */
export const PromoteIntent = defineIntent({
  name: 'parties:promote',
  schema: z.strictObject({ entity: z.number().int() }),
});

/** Sent to the invited player's client. */
export const PartyInvited = defineEvent({
  name: 'parties:invited',
  schema: z.strictObject({ from: z.number(), name: z.string(), to: z.number() }),
  broadcast: false,
});
/** A player joined a party. A new party emits it for the inviter too. */
export const PartyJoined = defineEvent({
  name: 'parties:joined',
  schema: z.strictObject({ party: z.number(), entity: z.number() }),
  broadcast: false,
});
/** A player left a party. The last one left in a party leaves it too, with the reason `left`. */
export const PartyLeft = defineEvent({
  name: 'parties:left',
  schema: z.strictObject({ party: z.number(), entity: z.number(), reason: z.enum(['left', 'kicked', 'logout']) }),
  broadcast: false,
});

/** The parties module's definition, shared by its server and browser parts. */
export const partiesModule = defineModule({
  id: 'parties',
  version: '0.1.0',
  optionalDependsOn: ['chat', 'stats', 'npc'],
  configSchema: PartiesConfigSchema,
  components: { PartyFrame },
  intents: { InviteIntent, AnswerIntent, LeaveIntent, KickIntent, PromoteIntent },
  events: { PartyInvited, PartyJoined, PartyLeft },
});

/** What a party call answers. `code` says why it was refused, such as `party_full`. */
export type PartyResult = { ok: true } | { ok: false; code: string };

/** The parties module's public server API: `ctx.use('parties')`. */
export interface PartiesApi {
  readonly config: PartiesConfig;
  /** The party ID of a player, if in one. */
  partyOf(player: EntityId): number | undefined;
  /** The members of a player's party (leader first), or just the player. */
  members(player: EntityId): readonly EntityId[];
  leader(player: EntityId): EntityId | undefined;
  /** Whether two players are in the same party. */
  together(a: EntityId, b: EntityId): boolean;
  invite(from: EntityId, to: EntityId): PartyResult;
  answer(player: EntityId, from: EntityId, accept: boolean): PartyResult;
  leave(player: EntityId): void;
  kick(leader: EntityId, member: EntityId): PartyResult;
  promote(leader: EntityId, member: EntityId): PartyResult;
}

declare module '@flagstone-engine/sim' {
  interface ModuleApis {
    parties: PartiesApi;
  }
}
