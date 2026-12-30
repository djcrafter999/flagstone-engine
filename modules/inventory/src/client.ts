import { type Decoration, defineClient, textSize } from '@flagstone-engine/client';
import { MoveToIntent } from '@flagstone-engine/sim';
import {
  Bag,
  CloseContainerIntent,
  ContainerWindow,
  type ContainerWindowValue,
  DropIntent,
  Equipment,
  GroundItem,
  type Item,
  inventoryModule,
  MoveIntent,
  OpenContainerIntent,
  PickedUp,
  PickUpIntent,
  type SlotRef,
  StoreIntent,
  type StoreRef,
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
  /** Opens a container (a built chest), walking next to it first if needed. */
  openContainer(entity: number): void;
}

declare module '@flagstone-engine/client' {
  interface ClientModuleApis {
    inventory: InventoryClientApi;
  }
}

const SLOT_CSS =
  'width:36px;height:36px;border:1px solid #556;border-radius:4px;background:#1a1d27;position:relative;display:flex;align-items:center;justify-content:center;cursor:default';

/** A slot of the bag, the equipment or the open container. */
type AnyRef = SlotRef | StoreRef;

const CONTAINER_REASONS: Readonly<Record<string, string>> = {
  too_far: 'Too far away',
  not_yours: 'Not yours',
  not_your_plot: 'Not your plot',
  not_here: 'It cannot be used here',
  stack_full: 'That stack is full',
  bad_slot: 'Nothing more fits there',
};

/** The inventory module's browser part: list it in `modules` in flagstone.config.ts. */
export const inventory = defineClient(inventoryModule, (ctx): InventoryClientApi => {
  const { config } = ctx;
  const items = ctx.content('items');
  const name = (id: string): string => items.get(id)?.name ?? id;

  /** One slot: icon, count, tooltip; drag source and drop target. */
  const slotView = (ref: AnyRef, stack: { item: string; count: number } | null, label: string): HTMLElement => {
    const el = document.createElement('div');
    el.style.cssText = SLOT_CSS;
    el.dataset.slot =
      'bag' in ref ? `bag:${ref.bag}` : 'equip' in ref ? `equip:${ref.equip}` : `container:${ref.container}`;
    if (stack !== null) {
      const def = items.get(stack.item);
      el.dataset.item = stack.item;
      el.title = `${name(stack.item)}${def?.description ? `\n${def.description}` : ''}${def?.onUse === undefined ? '' : '\nDouble-click to use.'}`;
      if (def?.sprite !== undefined) el.append(ctx.icon(def.sprite, def.animation, 32));
      else el.textContent = name(stack.item).slice(0, 3);
      if (stack.count > 1) {
        const n = document.createElement('span');
        n.textContent = String(stack.count);
        n.style.cssText = `position:absolute;right:2px;bottom:0;font-size:${textSize(10)};text-shadow:0 0 2px #000`;
        el.append(n);
      }
      el.draggable = true;
      el.addEventListener('dragstart', (e) => e.dataTransfer?.setData('application/x-tw-slot', JSON.stringify(ref)));
      if ('bag' in ref) el.addEventListener('dblclick', () => void ctx.send(UseIntent, { bag: ref.bag }));
    } else if (label !== '') {
      el.textContent = label;
      el.style.color = '#667';
      el.style.fontSize = textSize(9);
      el.style.lineHeight = '1.1';
      el.style.textAlign = 'center';
    }
    el.addEventListener('dragover', (e) => e.preventDefault());
    el.addEventListener('drop', (e) => {
      e.preventDefault();
      const from = parseRef(e.dataTransfer?.getData('application/x-tw-slot'));
      if (from !== null) move(from, ref);
    });
    return el;
  };
  const move = (from: AnyRef, to: AnyRef): void => {
    if (!('container' in from) && !('container' in to)) {
      void ctx.send(MoveIntent, { from, to });
      return;
    }
    // Equipment goes through the bag.
    const open = container();
    if (open !== null && !('equip' in from) && !('equip' in to))
      void ctx.send(StoreIntent, { entity: open.entity, from, to }).then(said);
  };
  const said = (r: { ok: boolean; code?: string }): void => {
    const self = ctx.self();
    if (!r.ok && self !== null) ctx.floatText(self, CONTAINER_REASONS[r.code ?? ''] ?? r.code ?? 'No', '#ff9e9e', 1200);
  };

  const own = () => {
    const self = ctx.self();
    return self === null ? undefined : ctx.entity(self);
  };

  // The open container, above the bag so stacks can be dragged between them.
  const container = (): ContainerWindowValue | null => own()?.get(ContainerWindow) ?? null;
  const containerPanel = ctx.panel({
    id: 'inventory:container',
    title: 'Container',
    position: 'bottom-right',
    mount(el) {
      const name = document.createElement('div');
      name.dataset.containerName = '';
      name.style.cssText = 'font-weight:bold;margin-bottom:4px';
      const grid = document.createElement('div');
      grid.style.cssText =
        'display:grid;grid-template-columns:repeat(5,36px);gap:3px;max-height:35vh;overflow-y:auto;padding-right:2px';
      el.append(name, grid);
      let last = 'null';
      let shown: number | null = null;
      ctx.onFrame(() => {
        const open = container();
        if (open !== null && open.entity === shown && !containerPanel.isOpen) {
          // The player closed the window with its x.
          shown = null;
          void ctx.send(CloseContainerIntent, {});
          return;
        }
        const key = JSON.stringify(open);
        if (key === last) return;
        last = key;
        if (open === null) {
          shown = null;
          containerPanel.close();
          grid.replaceChildren();
          return;
        }
        name.textContent = open.name;
        grid.replaceChildren(
          ...open.slots.map((s, i) => {
            const slot = slotView({ container: i }, s, '');
            // Left from when it had more slots: it can only be emptied.
            if (i >= open.size) slot.style.borderColor = '#a55';
            return slot;
          }),
        );
        if (open.entity !== shown) {
          shown = open.entity;
          containerPanel.open();
          bagPanel.open();
        }
      });
      return undefined;
    },
  });

  const bagPanel = ctx.panel({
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
  let pendingContainer: number | null = null;
  const inRange = (target: number, range = config.pickupRange): boolean => {
    const me = own()?.position;
    const it = ctx.entity(target)?.position;
    return (
      me !== undefined &&
      it !== undefined &&
      me.floor === it.floor &&
      Math.max(Math.abs(me.x - it.x), Math.abs(me.y - it.y)) <= range
    );
  };
  const openContainer = (target: number): void => {
    pending = null;
    if (inRange(target, config.containerRange)) {
      pendingContainer = null;
      void ctx.send(OpenContainerIntent, { entity: target }).then(said);
      return;
    }
    const it = ctx.entity(target)?.position;
    if (it === undefined) return;
    pendingContainer = target;
    void ctx.send(MoveToIntent, { x: it.x, y: it.y, floor: it.floor });
  };
  const pickUp = (target: number): void => {
    pendingContainer = null;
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
  // Names of items on one tile stack upwards, in the order that clicks pick them up. Items lie still, so their
  // places come from the frame before.
  let piles = new Map<string, number[]>();
  let seen = new Map<string, number[]>();
  ctx.decorate((e) => {
    if (e.position === undefined || e.get(GroundItem) === undefined) return undefined;
    const key = `${e.position.x},${e.position.y},${e.position.floor}`;
    const now = seen.get(key);
    if (now === undefined) seen.set(key, [e.id]);
    else now.push(e.id);
    const pile = piles.get(key);
    return pile === undefined ? undefined : pileTag(pile, e.id, ctx.mapText.names);
  });
  ctx.onFrame(() => {
    for (const pile of seen.values()) pile.sort((a, b) => a - b);
    piles = seen;
    seen = new Map();
  });
  ctx.onEntityClick((id) => {
    if (ctx.entity(id)?.get(GroundItem) === undefined) return false;
    pickUp(id);
    return true;
  });
  ctx.onFrame(() => {
    if (pendingContainer === null) return;
    if (ctx.entity(pendingContainer) === undefined) pendingContainer = null;
    else if (inRange(pendingContainer, config.containerRange)) openContainer(pendingContainer);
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

  return { item: (id) => items.get(id), currency, currencyName: config.currency.name, pickUp, openContainer };
});

/** Names shown over a pile of items; the line above them counts the rest. */
const PILE_NAMES = 4;

/** Where the name of one item of a pile goes. An item that lies alone keeps its usual tag. */
function pileTag(pile: readonly number[], id: number, textSize: number): Decoration | undefined {
  const at = pile.indexOf(id);
  if (at === -1 || pile.length === 1) return undefined;
  if (at > PILE_NAMES) return { label: '' };
  return {
    // Sprites differ in height, so the lines count from the tile.
    labelFrom: 'tile',
    labelOffset: at * (textSize + 4),
    ...(at === PILE_NAMES ? { label: `+${pile.length - PILE_NAMES} more` } : {}),
  };
}

function parseRef(text: string | undefined): AnyRef | null {
  if (text === undefined || text === '') return null;
  try {
    const v: unknown = JSON.parse(text);
    if (typeof v === 'object' && v !== null) {
      if ('bag' in v && typeof v.bag === 'number') return { bag: v.bag };
      if ('equip' in v && typeof v.equip === 'string') return { equip: v.equip };
      if ('container' in v && typeof v.container === 'number') return { container: v.container };
    }
  } catch {
    // not one of ours
  }
  return null;
}
