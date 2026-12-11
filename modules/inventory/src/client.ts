import { defineClient } from '@flagstone-engine/client';
import { MoveToIntent } from '@flagstone-engine/sim';
import {
  Bag,
  DropIntent,
  Equipment,
  GroundItem,
  type Item,
  inventoryModule,
  MoveIntent,
  PickedUp,
  PickUpIntent,
  type SlotRef,
  UseIntent,
} from './shared.ts';

/** The inventory module's browser API. */
export interface InventoryClientApi {
  item(id: string): Item | undefined;
  /** The player's currency now (the counter, or the currency item in the bag). */
  currency(): number;
  /** What currency is called (`gold`). */
  readonly currencyName: string;
  /** Picks up a ground item, walking next to it first if needed. */
  pickUp(entity: number): void;
}

declare module '@flagstone-engine/client' {
  interface ClientModuleApis {
    inventory: InventoryClientApi;
  }
}

const SLOT_CSS =
  'width:36px;height:36px;border:1px solid #556;border-radius:4px;background:#1a1d27;position:relative;display:flex;align-items:center;justify-content:center;cursor:default';

/** The inventory module's browser part: list it in `modules` in flagstone.config.ts. */
export const inventory = defineClient(inventoryModule, (ctx): InventoryClientApi => {
  const { config } = ctx;
  const items = ctx.content('items');
  const name = (id: string): string => items.get(id)?.name ?? id;

  /** One slot: icon, count, tooltip; drag source and drop target. */
  const slotView = (ref: SlotRef, stack: { item: string; count: number } | null, label: string): HTMLElement => {
    const el = document.createElement('div');
    el.style.cssText = SLOT_CSS;
    el.dataset.slot = 'bag' in ref ? `bag:${ref.bag}` : `equip:${ref.equip}`;
    if (stack !== null) {
      const def = items.get(stack.item);
      el.dataset.item = stack.item;
      el.title = `${name(stack.item)}${def?.description ? `\n${def.description}` : ''}${def?.onUse === undefined ? '' : '\nDouble-click to use.'}`;
      if (def?.sprite !== undefined) el.append(ctx.icon(def.sprite, def.animation, 32));
      else el.textContent = name(stack.item).slice(0, 3);
      if (stack.count > 1) {
        const n = document.createElement('span');
        n.textContent = String(stack.count);
        n.style.cssText = 'position:absolute;right:2px;bottom:0;font-size:10px;text-shadow:0 0 2px #000';
        el.append(n);
      }
      el.draggable = true;
      el.addEventListener('dragstart', (e) => e.dataTransfer?.setData('application/x-tw-slot', JSON.stringify(ref)));
      if ('bag' in ref) el.addEventListener('dblclick', () => void ctx.send(UseIntent, { bag: ref.bag }));
    } else if (label !== '') {
      el.textContent = label;
      el.style.color = '#667';
      el.style.fontSize = '9px';
    }
    el.addEventListener('dragover', (e) => e.preventDefault());
    el.addEventListener('drop', (e) => {
      e.preventDefault();
      const from = parseRef(e.dataTransfer?.getData('application/x-tw-slot'));
      if (from !== null) void ctx.send(MoveIntent, { from, to: ref });
    });
    return el;
  };

  const own = () => {
    const self = ctx.self();
    return self === null ? undefined : ctx.entity(self);
  };

  ctx.panel({
    id: 'inventory:bag',
    title: 'Bag (I)',
    key: 'KeyI',
    position: 'bottom-right',
    mount(el) {
      const grid = document.createElement('div');
      grid.style.cssText = 'display:grid;grid-template-columns:repeat(5,36px);gap:3px';
      const footer = document.createElement('div');
      footer.style.cssText = 'display:flex;justify-content:space-between;margin-top:6px;gap:8px';
      const money = document.createElement('span');
      money.dataset.currency = '';
      const drop = document.createElement('span');
      drop.textContent = 'Drop here';
      drop.style.cssText = 'border:1px dashed #667;border-radius:4px;padding:0 6px;color:#99a';
      drop.addEventListener('dragover', (e) => e.preventDefault());
      drop.addEventListener('drop', (e) => {
        e.preventDefault();
        const from = parseRef(e.dataTransfer?.getData('application/x-tw-slot'));
        if (from !== null && 'bag' in from) void ctx.send(DropIntent, { bag: from.bag });
      });
      footer.append(money, drop);
      el.append(grid, footer);
      let last = '';
      ctx.onFrame(() => {
        const bag = own()?.get(Bag);
        const key = JSON.stringify(bag ?? null);
        if (key === last) return;
        last = key;
        const slots: ({ item: string; count: number } | null)[] =
          bag?.slots ?? Array.from({ length: config.bagSlots }, () => null);
        grid.replaceChildren(...slots.map((s, i) => slotView({ bag: i }, s, '')));
        const amount =
          config.currency.item === undefined
            ? (bag?.currency ?? 0)
            : slots.reduce((n, s) => n + (s !== null && s.item === config.currency.item ? s.count : 0), 0);
        money.textContent = `${amount} ${config.currency.name}`;
        money.dataset.currency = String(amount);
      });
      return undefined;
    },
  });

  ctx.panel({
    id: 'inventory:equipment',
    title: 'Equipment (C)',
    key: 'KeyC',
    position: 'bottom-right',
    mount(el) {
      const list = document.createElement('div');
      list.style.cssText = 'display:grid;grid-template-columns:repeat(3,36px);gap:3px';
      el.append(list);
      let last = '';
      ctx.onFrame(() => {
        const eq = own()?.get(Equipment)?.slots ?? {};
        const key = JSON.stringify(eq);
        if (key === last) return;
        last = key;
        list.replaceChildren(
          ...config.equipSlots.map((slot) => {
            const id = eq[slot];
            return slotView({ equip: slot }, id === undefined ? null : { item: id, count: 1 }, slot.replace('_', ' '));
          }),
        );
      });
      return undefined;
    },
  });

  // Click a ground item to pick it up; walk next to it first when it is too far.
  let pending: number | null = null;
  const inRange = (target: number): boolean => {
    const me = own()?.position;
    const it = ctx.entity(target)?.position;
    return (
      me !== undefined &&
      it !== undefined &&
      me.floor === it.floor &&
      Math.max(Math.abs(me.x - it.x), Math.abs(me.y - it.y)) <= config.pickupRange
    );
  };
  const pickUp = (target: number): void => {
    if (inRange(target)) {
      pending = null;
      void ctx.send(PickUpIntent, { entity: target });
      return;
    }
    const it = ctx.entity(target)?.position;
    if (it === undefined) return;
    pending = target;
    void ctx.send(MoveToIntent, { x: it.x, y: it.y, floor: it.floor });
  };
  ctx.onEntityClick((id) => {
    if (ctx.entity(id)?.get(GroundItem) === undefined) return false;
    pickUp(id);
    return true;
  });
  ctx.onFrame(() => {
    if (pending === null) return;
    if (ctx.entity(pending) === undefined) pending = null;
    else if (inRange(pending)) pickUp(pending);
  });
  ctx.on(PickedUp, (e) => {
    if (e.entity !== ctx.self()) return;
    ctx.floatText(
      e.entity,
      e.item === null ? `+${e.count} ${config.currency.name}` : `+${name(e.item)}`,
      '#9fe870',
      1200,
    );
  });

  const currency = (): number => {
    const bag = own()?.get(Bag);
    if (bag === undefined) return 0;
    const id = config.currency.item;
    return id === undefined
      ? bag.currency
      : bag.slots.reduce((n, s) => n + (s !== null && s.item === id ? s.count : 0), 0);
  };

  return { item: (id) => items.get(id), currency, currencyName: config.currency.name, pickUp };
});

function parseRef(text: string | undefined): SlotRef | null {
  if (text === undefined || text === '') return null;
  try {
    const v: unknown = JSON.parse(text);
    if (typeof v === 'object' && v !== null) {
      if ('bag' in v && typeof v.bag === 'number') return { bag: v.bag };
      if ('equip' in v && typeof v.equip === 'string') return { equip: v.equip };
    }
  } catch {
    // not one of ours
  }
  return null;
}
