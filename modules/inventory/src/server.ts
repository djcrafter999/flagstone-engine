import type { EntityId } from '@flagstone-engine/schema';
import { defineServer } from '@flagstone-engine/server';
import { defineSystem, type MapInstance, Name, OK, Position, reject, Sprite } from '@flagstone-engine/sim';
import type { StatsApi } from '@flagstone-engine/stats/shared';
import {
  type At,
  Bag,
  type BagValue,
  bagOps,
  CurrencyChanged,
  DropIntent,
  Equipment,
  EquipmentChanged,
  GroundItem,
  type InventoryApi,
  type Item,
  ItemAdded,
  ItemRemoved,
  ItemUsed,
  inventoryModule,
  MoveIntent,
  PickedUp,
  PickUpIntent,
  type SlotRef,
  type Stack,
  UseIntent,
} from './shared.ts';

/** The inventory module's server part (Node): list it in `modules` in flagstone.config.ts. */
export const inventory = defineServer(inventoryModule, (ctx): InventoryApi => {
  const { config, world } = ctx;
  const items = ctx.content('items');
  const tables = ctx.content('loot_tables');
  const stats: StatsApi | undefined = ctx.has('stats') ? ctx.use('stats') : undefined;
  const currencyItem = config.currency.item;

  const bagOf = (instance: MapInstance, entity: EntityId): BagValue => {
    const bag = instance.entities.get(entity, Bag);
    if (bag !== undefined && bag.slots.length === config.bagSlots) return bag;
    // New character, or the bag size changed in the config: keep what fits.
    const slots: (Stack | null)[] = Array.from({ length: config.bagSlots }, (_, i) => bag?.slots[i] ?? null);
    return { slots, currency: bag?.currency ?? 0 };
  };
  const setBag = (instance: MapInstance, entity: EntityId, bag: BagValue): void =>
    instance.entities.set(entity, Bag, bag);
  const equipmentOf = (instance: MapInstance, entity: EntityId): Record<string, string> => ({
    ...(instance.entities.get(entity, Equipment)?.slots ?? {}),
  });

  /** Adds an equipped item's stat modifiers (source `inventory:<slot>`). */
  const applyModifiers = (entity: EntityId, slot: string, itemId: string | null): void => {
    if (stats === undefined) return;
    stats.removeModifiers(entity, `inventory:${slot}`);
    const def = itemId === null ? undefined : items.get(itemId);
    for (const m of def?.modifiers ?? []) stats.addModifier(entity, { source: `inventory:${slot}`, ...m });
  };

  const give = (entity: EntityId, itemId: string, count = 1): number => {
    const instance = world.instanceOf(entity);
    const def = items.get(itemId);
    if (instance === undefined || def === undefined || count <= 0) return count;
    const bag = bagOf(instance, entity);
    const r = bagOps.add(bag.slots, itemId, count, def);
    if (r.left < count) {
      setBag(instance, entity, { ...bag, slots: r.slots });
      instance.events.emit(ItemAdded, { entity, item: itemId, count: count - r.left });
    }
    return r.left;
  };

  const take = (entity: EntityId, itemId: string, count = 1): boolean => {
    const instance = world.instanceOf(entity);
    if (instance === undefined) return false;
    const bag = bagOf(instance, entity);
    const slots = bagOps.take(bag.slots, itemId, count);
    if (slots === null) return false;
    setBag(instance, entity, { ...bag, slots });
    instance.events.emit(ItemRemoved, { entity, item: itemId, count });
    return true;
  };

  const currency = (entity: EntityId): number => {
    const instance = world.instanceOf(entity);
    if (instance === undefined) return 0;
    const bag = bagOf(instance, entity);
    return currencyItem === undefined ? bag.currency : bagOps.count(bag.slots, currencyItem);
  };

  const addCurrency = (entity: EntityId, amount: number): boolean => {
    const instance = world.instanceOf(entity);
    if (instance === undefined || !Number.isInteger(amount)) return false;
    if (amount === 0) return true;
    if (currencyItem !== undefined) {
      const ok = amount > 0 ? give(entity, currencyItem, amount) === 0 : take(entity, currencyItem, -amount);
      if (ok) instance.events.emit(CurrencyChanged, { entity, amount: currency(entity), delta: amount });
      return ok;
    }
    const bag = bagOf(instance, entity);
    if (bag.currency + amount < 0) return false;
    setBag(instance, entity, { ...bag, currency: bag.currency + amount });
    instance.events.emit(CurrencyChanged, { entity, amount: bag.currency + amount, delta: amount });
    return true;
  };

  const spawnGround = (
    instance: MapInstance,
    at: At,
    itemId: string | null,
    count: number,
    owners: readonly string[] = [],
  ): EntityId[] => {
    if (count <= 0 || (itemId !== null && !items.has(itemId))) return [];
    const def = itemId === null ? undefined : items.get(itemId);
    const max = def === undefined ? count : def.stackable ? def.maxStack : 1;
    const out: EntityId[] = [];
    for (let left = count; left > 0; left -= max) {
      const id = instance.entities.create();
      instance.entities.set(id, Position, { x: at.x, y: at.y, floor: at.floor, facing: 'south' });
      instance.entities.set(id, GroundItem, {
        item: itemId,
        count: Math.min(left, max),
        owners: [...owners],
        ownedMs: owners.length === 0 ? 0 : config.ownershipMs,
        leftMs: config.decayMs,
      });
      dressGround(instance, id);
      out.push(id);
    }
    return out;
  };

  /** Name and sprite of a ground item, so clients draw it (also after a restore). */
  const dressGround = (instance: MapInstance, id: EntityId): void => {
    const g = instance.entities.get(id, GroundItem);
    if (g === undefined) return;
    const def = g.item === null ? undefined : items.get(g.item);
    const label =
      g.item === null
        ? `${g.count} ${config.currency.name}`
        : `${def?.name ?? g.item}${g.count > 1 ? ` x${g.count}` : ''}`;
    instance.entities.set(id, Name, { name: label });
    const sprite = (g.item === null ? config.currency.sprite : def?.sprite) ?? config.groundSprite;
    if (sprite !== undefined)
      instance.entities.set(id, Sprite, {
        spriteId: sprite,
        animation: g.item === null ? 'idle' : (def?.animation ?? 'idle'),
      });
  };

  const dropLoot = (instance: MapInstance, at: At, tableId: string, owners: readonly string[] = []): EntityId[] => {
    const table = tables.get(tableId);
    if (table === undefined) return [];
    const where = instance.findFreeTile(at) ?? at;
    const rng = world.rng;
    const out: EntityId[] = [];
    const total = table.entries.reduce((s, e) => s + e.weight, 0);
    for (let r = 0; r < table.rolls && total > 0; r++) {
      const pick = rng.next() * total;
      let sum = 0;
      const entry =
        table.entries.find((e) => {
          sum += e.weight;
          return pick < sum;
        }) ?? table.entries.at(-1);
      if (entry !== undefined)
        out.push(
          ...spawnGround(instance, where, entry.item, rng.int(entry.min, Math.max(entry.min, entry.max)), owners),
        );
    }
    for (const a of table.always)
      if (rng.next() < a.chance)
        out.push(...spawnGround(instance, where, a.item, rng.int(a.min, Math.max(a.min, a.max)), owners));
    if (table.currency !== undefined) {
      const amount = rng.int(table.currency.min, Math.max(table.currency.min, table.currency.max));
      if (amount > 0) out.push(...spawnGround(instance, where, currencyItem ?? null, amount, owners));
    }
    return out;
  };

  // Intents.
  const stackAt = (bag: BagValue, equip: Record<string, string>, ref: SlotRef): Stack | null => {
    if ('bag' in ref) return bag.slots[ref.bag] ?? null;
    const id = equip[ref.equip];
    return id === undefined ? null : { item: id, count: 1 };
  };
  const fitsSlot = (def: Item | undefined, ref: SlotRef): boolean => 'bag' in ref || def?.slot === ref.equip;

  ctx.intent(MoveIntent, (instance, entity, { from, to }) => {
    if (!instance.entities.has(entity, Bag)) return reject('no_bag');
    const bag = bagOf(instance, entity);
    const equip = equipmentOf(instance, entity);
    for (const ref of [from, to]) {
      if ('bag' in ref && ref.bag >= config.bagSlots) return reject('bad_slot');
      if ('equip' in ref && !config.equipSlots.includes(ref.equip)) return reject('bad_slot');
    }
    const a = stackAt(bag, equip, from);
    if (a === null) return reject('empty_slot');
    const b = stackAt(bag, equip, to);
    if (JSON.stringify(from) === JSON.stringify(to)) return OK;
    const defA = items.get(a.item);
    const defB = b === null ? undefined : items.get(b.item);
    if (!fitsSlot(defA, to) || (b !== null && !fitsSlot(defB, from))) return reject('wrong_slot');
    const slots = [...bag.slots];
    // Merge stacks of the same stackable item between bag slots.
    if ('bag' in from && 'bag' in to && b !== null && b.item === a.item && defA?.stackable === true) {
      const n = Math.min(a.count, defA.maxStack - b.count);
      if (n <= 0) return reject('stack_full');
      slots[to.bag] = { item: a.item, count: b.count + n };
      slots[from.bag] = a.count === n ? null : { item: a.item, count: a.count - n };
      setBag(instance, entity, { ...bag, slots });
      return OK;
    }
    const put = (ref: SlotRef, stack: Stack | null): void => {
      if ('bag' in ref) slots[ref.bag] = stack;
      else if (stack === null) delete equip[ref.equip];
      else equip[ref.equip] = stack.item;
    };
    put(to, a);
    put(from, b);
    setBag(instance, entity, { ...bag, slots });
    instance.entities.set(entity, Equipment, { slots: equip });
    for (const ref of [from, to])
      if ('equip' in ref) {
        const now = equip[ref.equip] ?? null;
        applyModifiers(entity, ref.equip, now);
        instance.events.emit(EquipmentChanged, { entity, slot: ref.equip, item: now });
      }
    return OK;
  });

  ctx.intent(DropIntent, (instance, entity, { bag: index, count }) => {
    const bag = bagOf(instance, entity);
    const stack = bag.slots[index];
    const pos = instance.entities.get(entity, Position);
    if (stack === null || stack === undefined) return reject('empty_slot');
    if (pos === undefined) return reject('no_position');
    const n = Math.min(count ?? stack.count, stack.count);
    const slots = [...bag.slots];
    slots[index] = n === stack.count ? null : { item: stack.item, count: stack.count - n };
    setBag(instance, entity, { ...bag, slots });
    instance.events.emit(ItemRemoved, { entity, item: stack.item, count: n });
    spawnGround(instance, pos, stack.item, n);
    return OK;
  });

  ctx.intent(PickUpIntent, (instance, entity, { entity: target }) => {
    const g = instance.entities.get(target as EntityId, GroundItem);
    const where = instance.entities.get(target as EntityId, Position);
    const me = instance.entities.get(entity, Position);
    if (g === undefined || where === undefined) return reject('not_found');
    if (me === undefined || me.floor !== where.floor) return reject('too_far');
    if (Math.max(Math.abs(me.x - where.x), Math.abs(me.y - where.y)) > config.pickupRange) return reject('too_far');
    const name = instance.entities.get(entity, Name)?.name ?? '';
    if (g.ownedMs > 0 && g.owners.length > 0 && !g.owners.includes(name)) return reject('not_yours');
    if (g.item === null) {
      if (!addCurrency(entity, g.count)) return reject('bag_full');
    } else {
      const left = give(entity, g.item, g.count);
      if (left === g.count) return reject('bag_full');
      if (left > 0) {
        instance.entities.set(target as EntityId, GroundItem, { ...g, count: left });
        dressGround(instance, target as EntityId);
        instance.events.emit(PickedUp, { entity, item: g.item, count: g.count - left });
        return OK;
      }
    }
    instance.entities.destroy(target as EntityId);
    instance.events.emit(PickedUp, { entity, item: g.item, count: g.count });
    return OK;
  });

  ctx.intent(UseIntent, (instance, entity, { bag: index }) => {
    const bag = bagOf(instance, entity);
    const stack = bag.slots[index];
    if (stack === null || stack === undefined) return reject('empty_slot');
    const def = items.get(stack.item);
    if (def?.onUse === undefined) return reject('not_usable');
    instance.events.emit(ItemUsed, { entity, item: stack.item });
    ctx.runScript(def.onUse, instance, { user: entity, item: stack.item, slot: index });
    if (def.consume ?? true) {
      const now = bagOf(instance, entity);
      const s = now.slots[index];
      if (s?.item === stack.item) {
        const slots = [...now.slots];
        slots[index] = s.count > 1 ? { item: s.item, count: s.count - 1 } : null;
        setBag(instance, entity, { ...now, slots });
        instance.events.emit(ItemRemoved, { entity, item: stack.item, count: 1 });
      }
    }
    return OK;
  });

  // Ground items: ownership runs out, then the item decays. Counted down once a second.
  const second = world.ticksFor(1000);
  ctx.system(
    defineSystem({
      id: 'inventory:ground',
      every: second,
      run: (instance) => {
        for (const id of instance.entities.with(GroundItem)) {
          const g = instance.entities.get(id, GroundItem);
          if (g === undefined) continue;
          if (g.leftMs <= 1000) {
            instance.entities.destroy(id);
            continue;
          }
          if (!instance.entities.has(id, Name)) dressGround(instance, id);
          instance.entities.set(id, GroundItem, {
            ...g,
            ownedMs: Math.max(0, g.ownedMs - 1000),
            leftMs: g.leftMs - 1000,
          });
        }
      },
    }),
  );

  // The live editor refuses to remove items that a character holds or that lie on the ground.
  ctx.contentUsers('items', (item) => {
    const out: string[] = [];
    for (const instance of world.instances.list())
      for (const id of instance.entities.ids()) {
        const g = instance.entities.get(id, GroundItem);
        const pos = instance.entities.get(id, Position);
        if (g?.item === item && pos !== undefined) out.push(`ground item at ${instance.key} (${pos.x}, ${pos.y})`);
        const bag = instance.entities.get(id, Bag);
        const eq = instance.entities.get(id, Equipment);
        const held =
          (bag?.slots.some((s) => s?.item === item) ?? false) || Object.values(eq?.slots ?? {}).includes(item);
        if (held) out.push(`${instance.entities.get(id, Name)?.name ?? `entity ${id}`}'s inventory`);
      }
    return out;
  });

  ctx.onPlayerEnter((instance, entity) => {
    setBag(instance, entity, bagOf(instance, entity));
    if (!instance.entities.has(entity, Equipment)) instance.entities.set(entity, Equipment, { slots: {} });
    for (const [slot, item] of Object.entries(equipmentOf(instance, entity))) applyModifiers(entity, slot, item);
  });

  const target = (name: string): EntityId | undefined => ctx.findPlayer(name)?.entity;
  ctx.command({
    name: 'inventory:give',
    role: 'admin',
    usage: '<player> <item> [count]',
    description: 'Puts items in a character bag.',
    run: ([who = '', item = '', n = '1']) => {
      const entity = target(who);
      const count = Number(n);
      if (entity === undefined) return { ok: false, output: `No playing character named '${who}'.` };
      if (!items.has(item)) return { ok: false, output: `Unknown item '${item}'.` };
      if (!Number.isInteger(count) || count < 1) return { ok: false, output: 'Count must be a positive whole number.' };
      const left = give(entity, item, count);
      return {
        ok: left < count,
        output: left === 0 ? `Gave ${count} ${item}.` : `Gave ${count - left}; the bag is full.`,
      };
    },
  });
  ctx.command({
    name: 'inventory:show',
    role: 'moderator',
    usage: '<player>',
    description: 'Lists a character bag, equipment and currency.',
    run: ([who = '']) => {
      const entity = target(who);
      const instance = entity === undefined ? undefined : world.instanceOf(entity);
      if (entity === undefined || instance === undefined)
        return { ok: false, output: `No playing character named '${who}'.` };
      const bag = bagOf(instance, entity);
      const list = bag.slots.flatMap((s, i) => (s === null ? [] : [`${i}: ${s.item} x${s.count}`]));
      const eq = Object.entries(equipmentOf(instance, entity)).map(([k, v]) => `${k}=${v}`);
      return {
        ok: true,
        output: `bag [${list.join(', ')}]; equipped [${eq.join(', ')}]; ${config.currency.name} ${currency(entity)}`,
      };
    },
  });

  return {
    config,
    item: (id) => items.get(id),
    give,
    take,
    count: (entity, item) => {
      const instance = world.instanceOf(entity);
      return instance === undefined ? 0 : bagOps.count(bagOf(instance, entity).slots, item);
    },
    currency,
    addCurrency,
    equipped: (entity) => {
      const instance = world.instanceOf(entity);
      return instance === undefined ? {} : equipmentOf(instance, entity);
    },
    spawnGround,
    dropLoot,
  };
});
