import type { EntityId } from '@flagstone-engine/schema';
import { defineComponent, defineEvent, defineIntent, defineModule } from '@flagstone-engine/sim';
import { z } from 'zod';

/** Rank permissions. `plots`: claim, abandon and share the guild's building plots (the building module). */
export const PERMISSIONS = ['invite', 'kick', 'promote', 'motd', 'disband', 'plots'] as const;
/** One of `PERMISSIONS`. */
export type Permission = (typeof PERMISSIONS)[number];

const RankSchema = z.strictObject({
  id: z.string().regex(/^[a-z][a-z0-9_]*$/, 'Use lowercase letters, digits and _.'),
  name: z.string().min(1),
  /** What this rank may do. `promote` sets ranks below its own; `kick` removes members below it. */
  can: z
    .array(z.enum(PERMISSIONS))
    .default([])
    .describe('What this rank may do. `promote` sets ranks below its own; `kick` removes members below it.'),
});
/** A guild rank from the config: its ID, name and permissions. */
export type Rank = z.output<typeof RankSchema>;

/** The guilds module's config: the second element of its `modules` entry. */
export const GuildsConfigSchema = z.strictObject({
  /** Highest first. The first is the leader's (one member); new members get the last. */
  ranks: z
    .array(RankSchema)
    .min(2)
    .default([
      { id: 'leader', name: 'Leader', can: ['invite', 'kick', 'promote', 'motd', 'disband', 'plots'] },
      { id: 'officer', name: 'Officer', can: ['invite', 'kick', 'promote', 'motd', 'plots'] },
      { id: 'member', name: 'Member', can: [] },
    ])
    .describe("Highest first. The first is the leader's (one member); new members get the last."),
  maxMembers: z.number().int().min(2).default(100).describe('Most members in one guild.'),
  /** Guild names: this many characters at least and at most. */
  nameLength: z
    .strictObject({ min: z.number().int().min(1).default(3), max: z.number().int().max(64).default(24) })
    .prefault({})
    .describe('Guild names: this many characters at least and at most.'),
  /** How long an invitation waits for an answer. */
  inviteMs: z.number().int().min(1000).default(60_000).describe('How long an invitation waits for an answer.'),
});
export type GuildsConfig = z.output<typeof GuildsConfigSchema>;

/** A guild as stored in the module's key-value store (`guild:<id>`). */
export const GuildRecordSchema = z.strictObject({
  id: z.string(),
  name: z.string(),
  motd: z.string(),
  /** Members by character name: their rank ID. */
  members: z.record(z.string(), z.string()),
});
export type GuildRecord = z.output<typeof GuildRecordSchema>;

/** A character's guild: saved with the character, seen by others (name tags, PvP protection). */
export const Membership = defineComponent({
  id: 'guilds:member',
  schema: z.strictObject({ guild: z.string(), name: z.string(), rank: z.string() }).nullable(),
  version: 1,
  persist: true,
  sync: 'observers',
});

const RosterSchema = z.strictObject({
  name: z.string(),
  motd: z.string(),
  /** Your rank ID. */
  rank: z.string(),
  ranks: z.array(z.strictObject({ id: z.string(), name: z.string(), can: z.array(z.string()) })),
  members: z.array(z.strictObject({ name: z.string(), rank: z.string(), online: z.boolean() })),
});
/** What the guild window shows: the guild, its ranks, and its members with who is online. */
export type RosterView = z.output<typeof RosterSchema>;

/** The guild window's data (null: not in a guild). Sent to its owner. */
export const Roster = defineComponent({
  id: 'guilds:roster',
  schema: RosterSchema.nullable(),
  version: 1,
  persist: false,
  sync: 'owner',
});

const name = z.string().min(1).max(64);
/** Found a guild with this name. */
export const CreateIntent = defineIntent({ name: 'guilds:create', schema: z.strictObject({ name }) });
/** Invite a character by name. */
export const InviteIntent = defineIntent({ name: 'guilds:invite', schema: z.strictObject({ name }) });
/** Answer an invitation to guild `guild` (its ID). */
export const AnswerIntent = defineIntent({
  name: 'guilds:answer',
  schema: z.strictObject({ guild: z.string().max(40), accept: z.boolean() }),
});
/**
 * Leave your guild. When the leader leaves, the highest-ranked member leads; when the last member
 * leaves, the guild ends.
 */
export const LeaveIntent = defineIntent({ name: 'guilds:leave', schema: z.strictObject({}) });
/** Remove the member with this character name. Needs the `kick` permission and a higher rank. */
export const KickIntent = defineIntent({ name: 'guilds:kick', schema: z.strictObject({ name }) });
/**
 * Give the member with this character name a rank ID. The leader hands over the lead by giving the
 * highest rank.
 */
export const SetRankIntent = defineIntent({
  name: 'guilds:setRank',
  schema: z.strictObject({ name, rank: z.string().max(40) }),
});
/** Set the guild's message of the day. */
export const MotdIntent = defineIntent({ name: 'guilds:motd', schema: z.strictObject({ text: z.string().max(200) }) });
/** End the guild for all its members. */
export const DisbandIntent = defineIntent({ name: 'guilds:disband', schema: z.strictObject({}) });

/** Sent to the invited player's client. */
export const GuildInvited = defineEvent({
  name: 'guilds:invited',
  schema: z.strictObject({ guild: z.string(), name: z.string(), from: z.string(), to: z.number() }),
  broadcast: false,
});
/** A guild changed. `member` is the character name it is about, null for `motd` and `disbanded`. */
export const GuildChanged = defineEvent({
  name: 'guilds:changed',
  schema: z.strictObject({
    guild: z.string(),
    /** created, joined, left, kicked, rank, motd, disbanded */
    what: z.string(),
    member: z.string().nullable(),
  }),
  broadcast: false,
});

/** The guilds module's definition, shared by its server and browser parts. */
export const guildsModule = defineModule({
  id: 'guilds',
  version: '0.1.0',
  optionalDependsOn: ['chat'],
  configSchema: GuildsConfigSchema,
  components: { Membership, Roster },
  intents: {
    CreateIntent,
    InviteIntent,
    AnswerIntent,
    LeaveIntent,
    KickIntent,
    SetRankIntent,
    MotdIntent,
    DisbandIntent,
  },
  events: { GuildInvited, GuildChanged },
});

/** What a guild call answers. `code` says why it was refused, such as `not_allowed`. */
export type GuildResult = { ok: true } | { ok: false; code: string };

/** The guilds module's public server API: `ctx.use('guilds')`. */
export interface GuildsApi {
  readonly config: GuildsConfig;
  /** A player's guild ID, name and rank. */
  guildOf(player: EntityId): { guild: string; name: string; rank: string } | undefined;
  /** Whether two players are in the same guild. */
  together(a: EntityId, b: EntityId): boolean;
  guild(id: string): GuildRecord | undefined;
  /** Guild IDs. */
  list(): readonly string[];
  create(player: EntityId, name: string): GuildResult;
  invite(player: EntityId, to: EntityId): GuildResult;
  answer(player: EntityId, guild: string, accept: boolean): GuildResult;
  leave(player: EntityId): GuildResult;
  /** Removes a member by character name (online or not). */
  kick(player: EntityId, member: string): GuildResult;
  setRank(player: EntityId, member: string, rank: string): GuildResult;
  motd(player: EntityId, text: string): GuildResult;
  disband(player: EntityId): GuildResult;
  /** Whether a player's rank allows something. */
  can(player: EntityId, permission: Permission): boolean;
}

declare module '@flagstone-engine/sim' {
  interface ModuleApis {
    guilds: GuildsApi;
  }
}
