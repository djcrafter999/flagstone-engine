import { type EntityId, ref } from '@flagstone-engine/schema';
import { defineComponent, defineEvent, defineIntent, defineModule } from '@flagstone-engine/sim';
import { z } from 'zod';

/** One item a shop sells. */
export const StockEntrySchema = z.strictObject({
  /** The item sold. */
  item: ref('items', 'The item sold.'),
  /** Price of one (default: the item's `value` times the shop's `markup`). */
  price: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe("Price of one (default: the item's `value` times the shop's `markup`)."),
  /** Limited stock, shared by every buyer; absent: unlimited. */
  count: z.number().int().min(1).optional().describe('Limited stock, shared by every buyer; absent: unlimited.'),
  /** With `count`: one more comes back every this many ms, up to `count`. */
  restockMs: z
    .number()
    .int()
    .min(100)
    .optional()
    .describe('With `count`: one more comes back every this many ms, up to `count`.'),
});
export type StockEntry = z.output<typeof StockEntrySchema>;

/** `content/shops/<name>.json`. */
export const ShopSchema = z.strictObject({
  /** Shown shop name. */
  name: z.string().min(1).describe('Shown shop name.'),
  /** What it sells, in this order. */
  stock: z.array(StockEntrySchema).default([]).describe('What it sells, in this order.'),
  /** What it buys from players: `all`, `none`, or `{ items, tags }` (an item matches either list). */
  buys: z
    .union([
      z.enum(['all', 'none']),
      z.strictObject({
        items: z.array(ref('items')).default([]),
        tags: z.array(z.string()).default([]),
      }),
    ])
    .default('all')
    .describe('What it buys from players: `all`, `none`, or `{ items, tags }` (an item matches either list).'),
  /** Default price of stock: the item's `value` times this. */
  markup: z.number().min(0).default(1).describe("Default price of stock: the item's `value` times this."),
  /** What it pays for one item: the item's `value` times this, rounded down. Items worth 0 are not bought. */
  sellRate: z
    .number()
    .min(0)
    .max(1)
    .default(0.5)
    .describe("What it pays for one item: the item's `value` times this, rounded down. Items worth 0 are not bought."),
});
export type Shop = z.output<typeof ShopSchema>;

/** The shops module's config: the second element of its `modules` entry. */
export const ShopsConfigSchema = z.strictObject({
  /** How far (tiles, any direction) a player may be from the shopkeeper. */
  range: z
    .number()
    .int()
    .min(1)
    .default(2)
    .describe('How far (tiles, any direction) a player may be from the shopkeeper.'),
  /** Items a player sold that they can buy back (at the price they got), newest first; kept until logout. */
  buyBackSlots: z
    .number()
    .int()
    .min(0)
    .max(30)
    .default(6)
    .describe('Items a player sold that they can buy back (at the price they got), newest first; kept until logout.'),
});
export type ShopsConfig = z.output<typeof ShopsConfigSchema>;

const OpenShopSchema = z.strictObject({
  shop: z.string(),
  name: z.string(),
  /** The shopkeeper (null when a script opened the shop without one). */
  keeper: z.number().nullable(),
  /** Stock in content order; `left` is null when unlimited. */
  stock: z.array(z.strictObject({ item: z.string(), price: z.number(), left: z.number().nullable() })),
  /** What the shop pays for one of each item in the player's bag that it buys. */
  offers: z.record(z.string(), z.number()),
  /** Sold items the player can buy back, newest first. */
  buyBack: z.array(z.strictObject({ item: z.string(), count: z.number(), price: z.number() })),
});
/** What the shop window shows: stock, prices the shop pays, and buy-back. */
export type OpenShopValue = z.output<typeof OpenShopSchema>;

/** The shop a player has open: what the window shows (null: none). Sent to its owner. */
export const OpenShop = defineComponent({
  id: 'shops:open',
  schema: OpenShopSchema.nullable(),
  version: 1,
  persist: false,
  sync: 'owner',
});

const count = z.number().int().min(1).max(9999).default(1);
/** Buy `count` of the stock entry at `index`. */
export const BuyIntent = defineIntent({
  name: 'shops:buy',
  schema: z.strictObject({ index: z.number().int().min(0).max(255), count }),
});
/** Sell `count` of the item in bag slot `slot`. */
export const SellIntent = defineIntent({
  name: 'shops:sell',
  schema: z.strictObject({ slot: z.number().int().min(0).max(255), count }),
});
/** Buy back the sold entry at `index`. */
export const BuyBackIntent = defineIntent({
  name: 'shops:buyBack',
  schema: z.strictObject({ index: z.number().int().min(0).max(63) }),
});
/** Close the open shop. */
export const CloseShopIntent = defineIntent({ name: 'shops:close', schema: z.strictObject({}) });

const trade = z.strictObject({
  player: z.number(),
  shop: z.string(),
  item: z.string(),
  count: z.number(),
  /** Currency for all of them. */
  total: z.number(),
});
/** A player opened a shop. `keeper` is the shopkeeper, null when a script opened it without one. */
export const ShopOpened = defineEvent({
  name: 'shops:opened',
  schema: z.strictObject({ player: z.number(), shop: z.string(), keeper: z.number().nullable() }),
  broadcast: false,
});
/** A player bought from a shop, or bought a sold item back. */
export const ItemBought = defineEvent({ name: 'shops:bought', schema: trade, broadcast: false });
/** A player sold to a shop. */
export const ItemSold = defineEvent({ name: 'shops:sold', schema: trade, broadcast: false });

/** The shops module's definition, shared by its server and browser parts. */
export const shopsModule = defineModule({
  id: 'shops',
  version: '0.1.0',
  dependsOn: ['inventory'],
  configSchema: ShopsConfigSchema,
  components: { OpenShop },
  contentTypes: { shops: ShopSchema },
  serverOnlyContent: ['shops'],
  intents: { BuyIntent, SellIntent, BuyBackIntent, CloseShopIntent },
  events: { ShopOpened, ItemBought, ItemSold },
});

/** What a shop call answers. `code` says why it was refused, such as `no_shop_open`. */
export type ShopResult = { ok: true } | { ok: false; code: string };

/** The shops module's public server API: `ctx.use('shops')`. */
export interface ShopsApi {
  readonly config: ShopsConfig;
  shop(id: string): Shop | undefined;
  /** Opens a shop for a player (closing any other); with a keeper, the player must stay in range. */
  open(player: EntityId, shop: string, keeper?: EntityId | null): ShopResult;
  close(player: EntityId): void;
  /** Buys from the open shop as the player would. */
  buy(player: EntityId, index: number, count?: number): ShopResult;
  /** Sells from a bag slot to the open shop. */
  sell(player: EntityId, slot: number, count?: number): ShopResult;
  buyBack(player: EntityId, index: number): ShopResult;
  /** What the player sees now, or undefined when no shop is open. */
  current(player: EntityId): OpenShopValue | undefined;
  /** Price of one stock entry. */
  price(shop: string, index: number): number | undefined;
  /** What the shop pays for one of an item, or undefined when it does not buy it. */
  offer(shop: string, item: string): number | undefined;
  /** Stock left of an entry (null: unlimited). */
  left(shop: string, index: number): number | null | undefined;
}

declare module '@flagstone-engine/sim' {
  interface ModuleApis {
    shops: ShopsApi;
  }
}
