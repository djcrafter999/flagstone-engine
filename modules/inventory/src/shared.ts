import { type EntityId, ref, scriptRef } from '@flagstone-engine/schema';
import { defineComponent, defineEvent, defineIntent, defineModule, type MapInstance } from '@flagstone-engine/sim';
import { z } from 'zod';

const slotName = z.string().regex(/^[a-z][a-z0-9_]*$/, 'Use lowercase letters, digits and _.');

/** `content/items/<name>.json`. */
export const ItemSchema = z.strictObject({
  /** Shown item name. */
  name: z.string().min(1).describe('Shown item name.'),
  /** Tooltip text. */
  description: z.string().default('').describe('Tooltip text.'),
  /** Sprite for the ground and the icon; `animation` picks the frame (default `idle`). */
  sprite: ref('sprites')
    .optional()
    .describe('Sprite for the ground and the icon; `animation` picks the frame (default `idle`).'),
  /** Animation of the sprite that shows this item; one sheet can hold many items. */
  animation: z
    .string()
    .default('idle')
    .describe('Animation of the sprite that shows this item; one sheet can hold many items.'),
  /** Whether several fit in one slot. */
  stackable: z.boolean().default(false).describe('Whether several fit in one slot.'),
  /** Most items in one stack. */
  maxStack: z.number().int().min(1).default(99).describe('Most items in one stack.'),
  /** Free value for games that limit carried weight. */
  weight: z.number().min(0).optional().describe('Free value for games that limit carried weight.'),
  /** Free strings for scripts and modules. */
  tags: z.array(z.string()).default([]).describe('Free strings for scripts and modules.'),
  /** Equipment slot it goes in (`main_hand`, `head`...). */
  slot: slotName.optional().describe('Equipment slot it goes in (`main_hand`, `head`...).'),
  /** Stat modifiers while equipped (with the stats module). */
  modifiers: z
    .array(z.strictObject({ target: z.string(), add: z.number().default(0), mul: z.number().default(0) }))
    .default([])
    .describe('Stat modifiers while equipped (with the stats module).'),
  /** Script run on use, with `{ user, item, slot }`. */
  onUse: scriptRef().optional().describe('Script run on use, with `{ user, item, slot }`.'),
  /** Whether using it takes one away (default: yes when it has `onUse`). */
  consume: z.boolean().optional().describe('Whether using it takes one away (default: yes when it has `onUse`).'),
  /** Value in currency, for shops later. */
  value: z.number().int().min(0).default(0).describe('Value in currency, for shops later.'),
});
export type Item = z.output<typeof ItemSchema>;

/** `content/loot_tables/<name>.json`: what drops when a monster dies. */
export const LootTableSchema = z.strictObject({
  /** Picks from `entries` this many times (by weight). */
  rolls: z.number().int().min(0).default(1).describe('Picks from `entries` this many times (by weight).'),
  /** Picked by weight, `rolls` times. */
  entries: z
    .array(
      z.strictObject({
        item: ref('items'),
        weight: z.number().min(0).default(1),
        min: z.number().int().min(1).default(1),
        max: z.number().int().min(1).default(1),
      }),
    )
    .default([])
    .describe('Picked by weight, `rolls` times.'),
  /** Dropped every time, each with its own chance (0..1). */
  always: z
    .array(
      z.strictObject({
        item: ref('items'),
        chance: z.number().min(0).max(1).default(1),
        min: z.number().int().min(1).default(1),
        max: z.number().int().min(1).default(1),
      }),
    )
    .default([])
    .describe('Dropped every time, each with its own chance (0..1).'),
  /** Currency dropped, between min and max. */
  currency: z
    .strictObject({ min: z.number().int().min(0), max: z.number().int().min(0) })
    .optional()
    .describe('Currency dropped, between min and max.'),
});
export type LootTable = z.output<typeof LootTableSchema>;

/** The inventory module's config: the second element of its `modules` entry. */
export const InventoryConfigSchema = z.strictObject({
  /** Slots in a character's bag. */
  bagSlots: z.number().int().min(1).max(200).default(20).describe("Slots in a character's bag."),
  /** Equipment slot names; items name one in `slot`. */
  equipSlots: z
    .array(slotName)
    .default(['head', 'chest', 'legs', 'feet', 'main_hand', 'off_hand'])
    .describe('Equipment slot names; items name one in `slot`.'),
  /** How long only the owners of dropped loot may pick it up. */
  ownershipMs: z
    .number()
    .int()
    .min(0)
    .default(30_000)
    .describe('How long only the owners of dropped loot may pick it up.'),
  /** How long items stay on the ground. */
  decayMs: z.number().int().min(1000).default(120_000).describe('How long items stay on the ground.'),
  /** Tiles away (any direction) an item can be picked up from. */
  pickupRange: z
    .number()
    .int()
    .min(0)
    .max(5)
    .default(1)
    .describe('Tiles away (any direction) an item can be picked up from.'),
  /** Tiles away (any direction, same floor) a container can be used from. */
  containerRange: z
    .number()
    .int()
    .min(1)
    .max(10)
    .default(1)
    .describe('Tiles away (any direction, same floor) a container can be used from.'),
  /** Currency: a counter with a name, or (with `item`) an ordinary stackable item. */
  currency: z
    .strictObject({
      name: z.string().default('gold'),
      item: ref('items').optional(),
      sprite: ref('sprites').optional(),
    })
    .prefault({})
    .describe('Currency: a counter with a name, or (with `item`) an ordinary stackable item.'),
  /** Sprite of items without one (and of currency on the ground). */
  groundSprite: ref('sprites').optional().describe('Sprite of items without one (and of currency on the ground).'),
});
export type InventoryConfig = z.output<typeof InventoryConfigSchema>;

const Stack = z.strictObject({ item: z.string(), count: z.number().int().min(1) });
/** An item ID and how many of it. */
export type Stack = z.output<typeof Stack>;

/** A character's bag and currency counter. Saved; sent to its owner. */
export const Bag = defineComponent({
  id: 'inventory:bag',
  schema: z.strictObject({ slots: z.array(Stack.nullable()), currency: z.number().int().min(0) }),
  version: 1,
  persist: true,
  sync: 'owner',
});
/** The bag's slots (null: empty) and the currency counter. */
export type BagValue = z.output<typeof Bag.schema>;

/** Equipped item IDs by slot. Saved; sent to its owner. */
export const Equipment = defineComponent({
  id: 'inventory:equipment',
  schema: z.strictObject({ slots: z.record(z.string(), z.string()) }),
  version: 1,
  persist: true,
  sync: 'owner',
});

/** An item (or currency) lying on a tile. Times count down in ms so saves survive restarts. */
export const GroundItem = defineComponent({
  id: 'inventory:ground',
  schema: z.strictObject({
    item: z.string().nullable(),
    count: z.number().int().min(1),
    /** Character names that may pick it up while `ownedMs` > 0. */
    owners: z.array(z.string()).describe('Character names that may pick it up while `ownedMs` > 0.'),
    ownedMs: z.number().int().min(0),
    leftMs: z.number().int().min(0),
  }),
  version: 1,
  persist: true,
  sync: 'observers',
});

/**
 * What a container holds, on the container's own entity, so it is saved in
 * one transaction with the bags its items came from. Never sent to clients:
 * players who have it open get `ContainerWindow`.
 */
export const Container = defineComponent({
  id: 'inventory:container',
  schema: z.strictObject({ slots: z.array(Stack.nullable()) }),
  version: 1,
  persist: true,
  sync: 'none',
});

/** The container a player has open (null: none), as its window shows it. */
export const ContainerWindow = defineComponent({
  id: 'inventory:containerWindow',
  schema: z
    .strictObject({
      /** The container's entity. */
      entity: z.number(),
      name: z.string(),
      /** Slots items can be put in. `slots` can be longer: the rest can only be emptied. */
      size: z.number().int().min(0),
      slots: z.array(Stack.nullable()),
    })
    .nullable(),
  version: 1,
  persist: false,
  sync: 'owner',
});
/** What a player with a container open sees of it. */
export type ContainerWindowValue = NonNullable<z.output<typeof ContainerWindow.schema>>;

/** A slot of the player: a bag slot by index, or an equipment slot by name. */
export const SlotRefSchema = z.union([
  z.strictObject({ bag: z.number().int().min(0) }),
  z.strictObject({ equip: slotName }),
]);
export type SlotRef = z.output<typeof SlotRefSchema>;

/**
 * Move a stack between bag and equipment slots: onto an empty slot, or merging or swapping with
 * what is there.
 */
export const MoveIntent = defineIntent({
  name: 'inventory:move',
  schema: z.strictObject({ from: SlotRefSchema, to: SlotRefSchema }),
});
/** Drop a bag slot's stack on the ground, or only `count` of it. */
export const DropIntent = defineIntent({
  name: 'inventory:drop',
  schema: z.strictObject({ bag: z.number().int().min(0), count: z.number().int().min(1).optional() }),
});
/** Pick up a ground item within `pickupRange`. */
export const PickUpIntent = defineIntent({
  name: 'inventory:pickUp',
  schema: z.strictObject({ entity: z.number().int().positive() }),
});
/** Use the item in a bag slot: runs its `onUse` script. */
export const UseIntent = defineIntent({
  name: 'inventory:use',
  schema: z.strictObject({ bag: z.number().int().min(0) }),
});

/** A slot of the player's bag, or of the container they have open. */
export const StoreRefSchema = z.union([
  z.strictObject({ bag: z.number().int().min(0) }),
  z.strictObject({ container: z.number().int().min(0) }),
]);
export type StoreRef = z.output<typeof StoreRefSchema>;

/** Open a container in range. */
export const OpenContainerIntent = defineIntent({
  name: 'inventory:openContainer',
  schema: z.strictObject({ entity: z.number().int().positive() }),
});
/** Close the open container. */
export const CloseContainerIntent = defineIntent({ name: 'inventory:closeContainer', schema: z.strictObject({}) });
/**
 * Move a stack between the bag and the open container (`entity`), or inside
 * the container: onto the same stackable item it merges, onto another it
 * swaps. A guard must look at the bag slot in `from` and in `to`: a swap
 * stores what the bag slot held.
 */
export const StoreIntent = defineIntent({
  name: 'inventory:store',
  schema: z.strictObject({ entity: z.number().int().positive(), from: StoreRefSchema, to: StoreRefSchema }),
});

const entity = z.number();
/** Items came into an entity's bag. `count` is how many fit. */
export const ItemAdded = defineEvent({
  name: 'inventory:itemAdded',
  schema: z.strictObject({ entity, item: z.string(), count: z.number() }),
  broadcast: false,
});
/** Items left an entity's bag. */
export const ItemRemoved = defineEvent({
  name: 'inventory:itemRemoved',
  schema: z.strictObject({ entity, item: z.string(), count: z.number() }),
  broadcast: false,
});
/** A player used an item. Emitted before its `onUse` script runs and before it is used up. */
export const ItemUsed = defineEvent({
  name: 'inventory:itemUsed',
  schema: z.strictObject({ entity, item: z.string() }),
  broadcast: false,
});
/** An equipment slot changed. `item` is what it holds now, null when empty. */
export const EquipmentChanged = defineEvent({
  name: 'inventory:equipmentChanged',
  schema: z.strictObject({ entity, slot: z.string(), item: z.string().nullable() }),
  broadcast: false,
});
/** An entity's currency changed by `delta` to `amount`. */
export const CurrencyChanged = defineEvent({
  name: 'inventory:currencyChanged',
  schema: z.strictObject({ entity, amount: z.number(), delta: z.number() }),
  broadcast: false,
});
const stored = z.strictObject({
  container: z.number(),
  /** The player who moved it, or null for a server call. */
  entity: z.number().nullable(),
  item: z.string(),
  count: z.number(),
});
/** Items went into a container. */
export const ItemStored = defineEvent({ name: 'inventory:itemStored', schema: stored, broadcast: false });
/** Items came out of a container. */
export const ItemTaken = defineEvent({ name: 'inventory:itemTaken', schema: stored, broadcast: false });
/** Something was picked up: the client shows it. */
export const PickedUp = defineEvent({
  name: 'inventory:pickedUp',
  schema: z.strictObject({ entity, item: z.string().nullable(), count: z.number() }),
  broadcast: true,
});

/** The inventory module's definition, shared by its server and browser parts. */
export const inventoryModule = defineModule({
  id: 'inventory',
  version: '0.1.0',
  optionalDependsOn: ['stats'],
  configSchema: InventoryConfigSchema,
  components: { Bag, Equipment, GroundItem, Container, ContainerWindow },
  contentTypes: { items: ItemSchema, loot_tables: LootTableSchema },
  serverOnlyContent: ['loot_tables'],
  intents: { MoveIntent, DropIntent, PickUpIntent, UseIntent, OpenContainerIntent, CloseContainerIntent, StoreIntent },
  events: { ItemAdded, ItemRemoved, ItemUsed, EquipmentChanged, CurrencyChanged, PickedUp, ItemStored, ItemTaken },
});

/** Where on a map. */
export interface At {
  readonly x: number;
  readonly y: number;
  readonly floor: number;
}

/**
 * Makes entities containers. A module adds one for the entities it knows;
 * the first kind that gives an entity slots decides about it.
 */
export interface ContainerKind {
  /**
   * How many slots this entity has, or undefined if it is not this kind's.
   * Asked every time, so it may change; fewer slots never delete items. 0:
   * no container, but what it still holds can be taken out.
   */
  slots(instance: MapInstance, container: EntityId): number | undefined;
  /** A reject code if this player may not use it, else undefined. Range is checked before. Default: everyone may. */
  refuse?(instance: MapInstance, player: EntityId, container: EntityId): string | undefined;
}

/** Containers: `ctx.use('inventory').containers`. */
export interface ContainersApi {
  addKind(kind: ContainerKind): void;
  /** A container's slots in order, null for an empty one; undefined if the entity is no container. */
  slots(container: EntityId): readonly (Readonly<Stack> | null)[] | undefined;
  /** Puts items in, whoever may open it; returns how many did not fit (all, if it is no container). */
  put(container: EntityId, item: string, count?: number): number;
  /** Takes items out if it holds enough; false otherwise. */
  take(container: EntityId, item: string, count?: number): boolean;
  /**
   * Takes everything out and returns the stacks (`[]` if there are none).
   * Destroying a container's entity destroys what is in it, so a game that
   * wants to keep the items empties it first, in the same tick.
   */
  empty(container: EntityId): Stack[];
  /** Opens it for a player, as if they had clicked it. Rejects: `not_a_container`, `too_far`, or the kind's code. */
  open(player: EntityId, container: EntityId): { ok: true } | { ok: false; code: string };
  close(player: EntityId): void;
  /** The container a player has open, or null. */
  opened(player: EntityId): EntityId | null;
}

/** The inventory module's public server API: `ctx.use('inventory')`. */
export interface InventoryApi {
  readonly config: InventoryConfig;
  item(id: string): Item | undefined;
  /** Adds items to a bag; returns how many did not fit. */
  give(entity: EntityId, item: string, count?: number): number;
  /** Removes items if the bag has enough; false otherwise. */
  take(entity: EntityId, item: string, count?: number): boolean;
  count(entity: EntityId, item: string): number;
  /** The bag's slots in order, null for an empty one (`[]` for an entity not in the world). */
  slots(entity: EntityId): readonly (Readonly<Stack> | null)[];
  /**
   * Swaps everything in a bag slot for another item, which stays in that
   * slot (an upgrade, a cleansed relic). `count` is as many as were there
   * unless given. False, with nothing changed, if the slot is empty, the
   * item is unknown or that many do not fit in one slot.
   */
  replace(entity: EntityId, slot: number, item: string, count?: number): boolean;
  currency(entity: EntityId): number;
  /** Adds (or with a negative amount spends) currency; false if there is not enough. */
  addCurrency(entity: EntityId, amount: number): boolean;
  equipped(entity: EntityId): Readonly<Record<string, string>>;
  /** Puts items on the ground; `owners` (character names) get them first. Returns the new entities. */
  spawnGround(
    instance: MapInstance,
    at: At,
    item: string | null,
    count: number,
    owners?: readonly string[],
  ): EntityId[];
  /** Rolls a loot table (with `world.rng`) and puts the result on the ground around `at`. */
  dropLoot(instance: MapInstance, at: At, table: string, owners?: readonly string[]): EntityId[];
  /** Entities that hold items (chests). */
  readonly containers: ContainersApi;
}

declare module '@flagstone-engine/sim' {
  interface ModuleApis {
    inventory: InventoryApi;
  }
}

/** Bag arithmetic, pure: used by the server and by tests. */
export const bagOps = {
  /** Adds into existing stacks, then empty slots. Returns the new slots and what did not fit. */
  add(
    slots: readonly (Stack | null)[],
    id: string,
    count: number,
    def: Item,
  ): { slots: (Stack | null)[]; left: number } {
    const out = [...slots];
    let left = count;
    const max = def.stackable ? def.maxStack : 1;
    if (def.stackable)
      for (let i = 0; i < out.length && left > 0; i++) {
        const s = out[i];
        if (s?.item === id && s.count < max) {
          const n = Math.min(left, max - s.count);
          out[i] = { item: id, count: s.count + n };
          left -= n;
        }
      }
    for (let i = 0; i < out.length && left > 0; i++)
      if (out[i] === null || out[i] === undefined) {
        const n = Math.min(left, max);
        out[i] = { item: id, count: n };
        left -= n;
      }
    return { slots: out, left };
  },
  count(slots: readonly (Stack | null)[], id: string): number {
    return slots.reduce((n, s) => n + (s?.item === id ? s.count : 0), 0);
  },
  /** Removes `count` of an item from the last stacks first; null if there are not enough. */
  take(slots: readonly (Stack | null)[], id: string, count: number): (Stack | null)[] | null {
    if (bagOps.count(slots, id) < count) return null;
    const out = [...slots];
    let left = count;
    for (let i = out.length - 1; i >= 0 && left > 0; i--) {
      const s = out[i];
      if (s?.item !== id) continue;
      const n = Math.min(left, s.count);
      out[i] = s.count === n ? null : { item: id, count: s.count - n };
      left -= n;
    }
    return out;
  },
};
