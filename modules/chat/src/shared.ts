import type { EntityId } from '@flagstone-engine/schema';
import { defineEvent, defineIntent, defineModule, type MapInstance } from '@flagstone-engine/sim';
import { z } from 'zod';

/** The chat module's config: the second element of its `modules` entry. */
export const ChatConfigSchema = z.strictObject({
  /** Longest line in characters; longer lines are rejected with `too_long`. */
  maxLength: z
    .number()
    .int()
    .min(1)
    .max(1000)
    .default(200)
    .describe('Longest line in characters; longer lines are rejected with `too_long`.'),
  /** Local chat reaches players on the same floor this many tiles away. */
  localRange: z
    .number()
    .int()
    .min(1)
    .default(12)
    .describe('Local chat reaches players on the same floor this many tiles away.'),
  /** Whether the global channel exists. */
  global: z.boolean().default(true).describe('Whether the global channel exists.'),
  /** Whether players can whisper. */
  whisper: z.boolean().default(true).describe('Whether players can whisper.'),
  /** At most `messages` lines per `perMs`; more are rejected with `flood`. */
  flood: z
    .strictObject({ messages: z.number().int().min(1).default(5), perMs: z.number().int().min(100).default(5000) })
    .prefault({})
    .describe('At most `messages` lines per `perMs`; more are rejected with `flood`.'),
  /** Words replaced with asterisks by the built-in filter (whole words, any case). */
  blockedWords: z
    .array(z.string().min(1))
    .default([])
    .describe('Words replaced with asterisks by the built-in filter (whole words, any case).'),
});
export type ChatConfig = z.output<typeof ChatConfigSchema>;

/** A player says something on a channel; `to` names the whisper target. */
export const SayIntent = defineIntent({
  name: 'chat:say',
  schema: z.strictObject({
    channel: z.string().min(1).max(32),
    text: z.string().max(1000),
    to: z.string().min(1).max(64).optional(),
  }),
});

/** One chat line, delivered to the players who should read it. */
export const ChatLine = defineEvent({
  name: 'chat:line',
  schema: z.strictObject({
    channel: z.string(),
    /** Sender name; empty for system lines. */
    from: z.string().describe('Sender name; empty for system lines.'),
    entity: z.number().nullable(),
    text: z.string(),
    /** Whisper target name. */
    to: z.string().optional().describe('Whisper target name.'),
  }),
  broadcast: false,
});

/** The chat module's definition, shared by its server and browser parts. */
export const chatModule = defineModule({
  id: 'chat',
  version: '0.1.0',
  configSchema: ChatConfigSchema,
  intents: { SayIntent },
  events: { ChatLine },
});

/** Who reads a line: entities, every playing client, or a reject code. */
export type Audience = readonly EntityId[] | 'all' | { readonly reject: string };

/** A chat channel. Modules add theirs (party, guild, trade) with `channel`. */
export interface ChannelDef {
  readonly id: string;
  readonly label: string;
  /** Whether players may write in it (system channels: false). */
  readonly writable?: boolean;
  audience(instance: MapInstance, sender: EntityId, to: string | undefined): Audience;
}

/** Changes a line before it is sent: a new text, or null to drop it (`filtered`). */
export type ChatFilter = (text: string, sender: EntityId, channel: string) => string | null;

/** The chat module's public server API: `ctx.use('chat')`. */
export interface ChatApi {
  readonly config: ChatConfig;
  /** Adds a channel; its ID starts with the adding module's ID unless it is chat's own. */
  channel(def: ChannelDef): void;
  channels(): readonly ChannelDef[];
  /** Sends a line as a player, with every check a client line gets. */
  say(
    instance: MapInstance,
    sender: EntityId,
    channel: string,
    text: string,
    to?: string,
  ): { ok: true } | { ok: false; code: string };
  /** Sends a system line (no sender). */
  system(text: string, to: readonly EntityId[] | 'all'): void;
  /** Mutes an account (by account or character name) for `ms`. */
  mute(name: string, ms: number): void;
  unmute(name: string): boolean;
  /** Milliseconds of mute left (0: not muted). */
  muted(name: string): number;
  /** Adds a word filter; filters run in the order added, after the built-in one. */
  filter(filter: ChatFilter): void;
}

declare module '@flagstone-engine/sim' {
  interface ModuleApis {
    chat: ChatApi;
  }
}
