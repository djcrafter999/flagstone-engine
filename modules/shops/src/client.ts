import { defineClient, textSize } from '@flagstone-engine/client';
import type {} from '@flagstone-engine/inventory/client';
import { Bag } from '@flagstone-engine/inventory/shared';
import {
  BuyBackIntent,
  BuyIntent,
  CloseShopIntent,
  OpenShop,
  type OpenShopValue,
  SellIntent,
  shopsModule,
} from './shared.ts';

/** The shops module's browser API. */
export interface ShopsClientApi {
  /** The open shop, or null. */
  current(): OpenShopValue | null;
  buy(index: number, count?: number): void;
  sell(slot: number, count?: number): void;
}

declare module '@flagstone-engine/client' {
  interface ClientModuleApis {
    shops: ShopsClientApi;
  }
}

const ROW_CSS = 'display:flex;align-items:center;gap:6px;padding:2px 0';
/** The most one intent moves (`SellIntent`). */
const MOST = 9999;
/** How many the second Buy button buys, at most. */
const BUY_MANY = 10;
const BUTTON_CSS =
  'background:#1a1d27;color:#dde;border:1px solid #445;border-radius:4px;padding:1px 6px;cursor:pointer;white-space:nowrap';

/** The shops module's browser part: list it in `modules` in flagstone.config.ts. */
export const shops = defineClient(shopsModule, (ctx): ShopsClientApi => {
  const inventory = ctx.use('inventory');
  const me = () => {
    const id = ctx.self();
    return id === null ? undefined : ctx.entity(id);
  };
  const current = (): OpenShopValue | null => me()?.get(OpenShop) ?? null;
  const buy = (index: number, count = 1): void => {
    void ctx.send(BuyIntent, { index, count });
  };
  const sell = (slot: number, count = 1): void => {
    void ctx.send(SellIntent, { slot, count });
  };

  const heading = (text: string): HTMLElement => {
    const h = document.createElement('div');
    h.textContent = text;
    h.style.cssText = 'font-weight:bold;color:#ffd479;margin:6px 0 2px';
    return h;
  };
  const button = (label: string, onClick: () => void, disabled = false): HTMLElement => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    b.style.cssText = BUTTON_CSS;
    b.disabled = disabled;
    b.addEventListener('click', onClick);
    return b;
  };
  const row = (item: string, label: string, ...buttons: HTMLElement[]): HTMLElement => {
    const r = document.createElement('div');
    r.style.cssText = ROW_CSS;
    r.dataset.item = item;
    const def = inventory.item(item);
    if (def?.sprite !== undefined) r.append(ctx.icon(def.sprite, def.animation, 24));
    const text = document.createElement('span');
    text.textContent = label;
    text.style.marginRight = 'auto';
    if (def?.description) text.title = def.description;
    r.append(text, ...buttons);
    return r;
  };
  /** How many "Buy <n>" buys: up to ten, at most one stack and what is left; 1 or less means no such button. */
  const buyMany = (item: string, left: number | null): number => {
    const def = inventory.item(item);
    return def?.stackable === true ? Math.min(BUY_MANY, def.maxStack, left ?? BUY_MANY) : 1;
  };
  const name = (item: string): string => inventory.item(item)?.name ?? item;

  const window = ctx.panel({
    id: 'shops:window',
    title: 'Shop',
    position: 'center',
    mount(el) {
      el.style.cssText = 'min-width:300px;max-width:420px;max-height:70vh;overflow:auto';
      let last = '';
      ctx.onFrame(() => {
        const open = current();
        const bag = me()?.get(Bag);
        const key = JSON.stringify([open, bag]);
        if (open !== null && last !== '' && !last.startsWith('[null') && key === last && !window.isOpen) {
          // The player closed the window with its x.
          void ctx.send(CloseShopIntent, {});
          last = 'closing';
          return;
        }
        if (key === last) return;
        last = key;
        if (open === null) {
          window.close();
          el.replaceChildren();
          return;
        }
        const money = inventory.currency();
        const title = document.createElement('div');
        title.textContent = open.name;
        title.dataset.shopName = '';
        title.style.cssText = `font-weight:bold;font-size:${textSize(14)}`;
        const parts: HTMLElement[] = [title];
        if (open.stock.length > 0) parts.push(heading('For sale'));
        open.stock.forEach((s, i) => {
          const left = s.left === null ? '' : ` (${s.left} left)`;
          const many = buyMany(s.item, s.left);
          const r = row(
            s.item,
            `${name(s.item)}: ${s.price}${left}`,
            button('Buy', () => buy(i), s.left === 0),
            ...(many > 1 ? [button(`Buy ${many}`, () => buy(i, many), money < s.price * many)] : []),
          );
          r.dataset.stock = String(i);
          parts.push(r);
        });
        const sellable = (bag?.slots ?? []).flatMap((stack, slot) =>
          stack !== null && open.offers[stack.item] !== undefined ? [{ ...stack, slot }] : [],
        );
        if (sellable.length > 0) parts.push(heading('Sell'));
        for (const s of sellable) {
          const each = open.offers[s.item] ?? 0;
          const r = row(
            s.item,
            `${name(s.item)}${s.count > 1 ? ` x${s.count}` : ''}: ${each} each`,
            button('Sell', () => sell(s.slot)),
            ...(s.count > 1 ? [button('Sell all', () => sell(s.slot, Math.min(s.count, MOST)))] : []),
          );
          r.dataset.sell = String(s.slot);
          parts.push(r);
        }
        if (open.buyBack.length > 0) parts.push(heading('Buy back'));
        open.buyBack.forEach((b, i) => {
          const r = row(
            b.item,
            `${name(b.item)}${b.count > 1 ? ` x${b.count}` : ''}: ${b.price}`,
            button('Buy back', () => void ctx.send(BuyBackIntent, { index: i })),
          );
          r.dataset.buyBack = String(i);
          parts.push(r);
        });
        const footer = document.createElement('div');
        footer.style.cssText = 'margin-top:6px;color:#bbc';
        footer.dataset.shopCurrency = String(money);
        footer.textContent = `You have ${money} ${inventory.currencyName}.`;
        parts.push(footer);
        el.replaceChildren(...parts);
        window.open();
      });
      return undefined;
    },
  });

  return { current, buy, sell };
});
