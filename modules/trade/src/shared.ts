import type { EntityId } from '@flagstone-engine/schema';
import { defineComponent, defineEvent, defineIntent, defineModule } from '@flagstone-engine/sim';
import { z } from 'zod';

/** The trade module's config: the second element of its `modules` entry. */
export const TradeConfigSchema = z.strictObject({
  /** How far apart (tiles, any direction) two players may be to trade; farther cancels. */
  range: z
    .number()
    .int()
    .min(1)
    .default(3)
    .describe('How far apart (tiles, any direction) two players may be to trade; farther cancels.'),
  /** How long a trade request waits for an answer. */
  requestMs: z.number().int().min(1000).default(30_000).describe('How long a trade request waits for an answer.'),
  /** Most bag slots one side may offer. */
  maxSlots: z.number().int().min(1).max(40).default(12).describe('Most bag slots one side may offer.'),
});
export type TradeConfig = z.output<typeof TradeConfigSchema>;

/** Marks a player that can be asked to trade (clients use it to find trading partners). */
export const Tradable = defineComponent({
  id: 'trade:tradable',
  schema: z.strictObject({}),
  version: 1,
  persist: false,
  sync: 'observers',
});

const OfferedSchema = z.strictObject({ slot: z.number(), item: z.string(), count: z.number() });
/** One offered stack: the bag slot it is in, its item and how many. */
export type Offered = z.output<typeof OfferedSchema>;
const SideSchema = z.strictObject({
  items: z.array(OfferedSchema),
  currency: z.number(),
  /** Step one: happy with both offers. */
  ready: z.boolean(),
  /** Step two (after both are ready): do it. */
  confirmed: z.boolean(),
});
/** What one side offers, and whether they agreed. */
export type TradeSide = z.output<typeof SideSchema>;

const TradeViewSchema = z.strictObject({
  partner: z.number(),
  partnerName: z.string(),
  /** `offer` until both are ready, then `confirm`. Any change of either offer goes back to `offer`. */
  stage: z.enum(['offer', 'confirm']),
  mine: SideSchema,
  theirs: SideSchema,
});
/** The trade as one player sees it. */
export type TradeView = z.output<typeof TradeViewSchema>;

/** The trade a player is in: what the window shows (null: none). Sent to its owner. */
export const TradeWindow = defineComponent({
  id: 'trade:window',
  schema: TradeViewSchema.nullable(),
  version: 1,
  persist: false,
  sync: 'owner',
});

/** Ask a player to trade. */
export const RequestIntent = defineIntent({
  name: 'trade:request',
  schema: z.strictObject({ entity: z.number().int() }),
});
/** Answer a request from `entity`. */
export const AnswerIntent = defineIntent({
  name: 'trade:answer',
  schema: z.strictObject({ entity: z.number().int(), accept: z.boolean() }),
});
/** Replace your whole offer: bag slots with counts, and currency. */
export const OfferIntent = defineIntent({
  name: 'trade:offer',
  schema: z.strictObject({
    items: z
      .array(z.strictObject({ slot: z.number().int().min(0).max(255), count: z.number().int().min(1).max(9999) }))
      .max(40),
    currency: z.number().int().min(0).max(1_000_000_000),
  }),
});
/** Agree to both offers as they are now. Once both are ready, both can confirm. */
export const ReadyIntent = defineIntent({ name: 'trade:ready', schema: z.strictObject({}) });
/** Confirm the trade after both are ready. When both have confirmed, the items change hands. */
export const ConfirmIntent = defineIntent({ name: 'trade:confirm', schema: z.strictObject({}) });
/** Cancel the trade you are in. */
export const CancelIntent = defineIntent({ name: 'trade:cancel', schema: z.strictObject({}) });

/** Sent to the asked player's client (and the server's listeners). */
export const TradeRequested = defineEvent({
  name: 'trade:requested',
  schema: z.strictObject({ from: z.number(), name: z.string(), to: z.number() }),
  broadcast: false,
});
/** Sent to both players' clients. */
export const TradeCompleted = defineEvent({
  name: 'trade:completed',
  schema: z.strictObject({
    a: z.number(),
    b: z.number(),
    /** What `a` gave and `b` gave. */
    gave: z.array(
      z.strictObject({ items: z.array(z.strictObject({ item: z.string(), count: z.number() })), currency: z.number() }),
    ),
  }),
  broadcast: false,
});
/** Sent to both players' clients: why a trade (or a request) ended without a swap. */
export const TradeCancelled = defineEvent({
  name: 'trade:cancelled',
  schema: z.strictObject({ players: z.array(z.number()), reason: z.string() }),
  broadcast: false,
});

/** The trade module's definition, shared by its server and browser parts. */
export const tradeModule = defineModule({
  id: 'trade',
  version: '0.1.0',
  dependsOn: ['inventory'],
  optionalDependsOn: ['combat'],
  configSchema: TradeConfigSchema,
  components: { Tradable, TradeWindow },
  intents: { RequestIntent, AnswerIntent, OfferIntent, ReadyIntent, ConfirmIntent, CancelIntent },
  events: { TradeRequested, TradeCompleted, TradeCancelled },
});

/** What a trade call answers. `code` says why it was refused, such as `not_ready`. */
export type TradeResult = { ok: true } | { ok: false; code: string };

/** The trade module's public server API: `ctx.use('trade')`. */
export interface TradeApi {
  readonly config: TradeConfig;
  /** Asks `to` to trade with `from` (range checked). */
  request(from: EntityId, to: EntityId): TradeResult;
  /** Answers a pending request; accepting opens the trade window for both. */
  answer(player: EntityId, from: EntityId, accept: boolean): TradeResult;
  /** Replaces a player's offer (bag slots and counts, currency). Resets both sides' ready and confirm. */
  offer(player: EntityId, items: readonly { slot: number; count: number }[], currency: number): TradeResult;
  ready(player: EntityId): TradeResult;
  /** The second step; when both confirmed, the swap happens and both characters are saved at once. */
  confirm(player: EntityId): TradeResult;
  cancel(player: EntityId, reason?: string): void;
  /** What the player's trade window shows, or undefined when not trading. */
  current(player: EntityId): TradeView | undefined;
}

declare module '@flagstone-engine/sim' {
  interface ModuleApis {
    trade: TradeApi;
  }
}
