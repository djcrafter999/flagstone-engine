import { defineClient, textSize } from '@flagstone-engine/client';
import type {} from '@flagstone-engine/inventory/client';
import { Bag } from '@flagstone-engine/inventory/shared';
import {
  AnswerIntent,
  CancelIntent,
  ConfirmIntent,
  OfferIntent,
  ReadyIntent,
  RequestIntent,
  Tradable,
  TradeCancelled,
  TradeCompleted,
  TradeRequested,
  type TradeSide,
  type TradeView,
  TradeWindow,
  tradeModule,
} from './shared.ts';

/** The trade module's browser API. */
export interface TradeClientApi {
  /** The trade in progress, or null. */
  current(): TradeView | null;
  /** Asks a player to trade. */
  request(entity: number): void;
}

declare module '@flagstone-engine/client' {
  interface ClientModuleApis {
    trade: TradeClientApi;
  }
}

const BUTTON_CSS =
  'background:#1a1d27;color:#dde;border:1px solid #445;border-radius:4px;padding:2px 8px;cursor:pointer';
const REASONS: Record<string, string> = {
  declined: 'declined the trade',
  cancelled: 'The trade was cancelled.',
  too_far: 'The trade ended: too far apart.',
  left: 'The trade ended: they left.',
  died: 'The trade ended.',
};

/** The trade module's browser part: list it in `modules` in flagstone.config.ts. */
export const trade = defineClient(tradeModule, (ctx): TradeClientApi => {
  const { config } = ctx;
  const inventory = ctx.use('inventory');
  const me = () => {
    const id = ctx.self();
    return id === null ? undefined : ctx.entity(id);
  };
  const current = (): TradeView | null => me()?.get(TradeWindow) ?? null;
  const request = (entity: number): void => {
    void ctx.send(RequestIntent, { entity });
  };
  const distance = (id: number): number => {
    const a = me()?.position;
    const b = ctx.entity(id)?.position;
    if (a === undefined || b === undefined || a.floor !== b.floor) return Number.POSITIVE_INFINITY;
    return Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
  };

  ctx.bind('KeyT', 'Ask the nearest player to trade', () => {
    let best: number | null = null;
    let bestD = Number.POSITIVE_INFINITY;
    for (const e of ctx.entities()) {
      if (e.id === ctx.self() || e.get(Tradable) === undefined) continue;
      const d = distance(e.id);
      if (d <= config.range && d < bestD) {
        best = e.id;
        bestD = d;
      }
    }
    if (best !== null) request(best);
  });

  // Who asked: one line each with Accept / Decline.
  const asks = new Map<number, string>();
  const prompt = ctx.panel({
    id: 'trade:requests',
    title: 'Trade requests',
    position: 'top-right',
    quiet: true,
    mount(el) {
      let last = '';
      ctx.onFrame(() => {
        // A trade window with someone answers their request (asking back counts as accepting).
        const open = current();
        if (open !== null) asks.delete(open.partner);
        const key = JSON.stringify([...asks]);
        if (key === last) return;
        last = key;
        el.replaceChildren(
          ...[...asks].map(([from, name]) => {
            const row = document.createElement('div');
            row.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px;align-items:center';
            row.dataset.tradeRequest = String(from);
            const text = document.createElement('span');
            text.textContent = `${name} wants to trade.`;
            const answer = (accept: boolean) => {
              asks.delete(from);
              void ctx.send(AnswerIntent, { entity: from, accept });
            };
            const yes = document.createElement('button');
            yes.type = 'button';
            yes.textContent = 'Accept';
            yes.style.cssText = BUTTON_CSS;
            yes.addEventListener('click', () => answer(true));
            const no = document.createElement('button');
            no.type = 'button';
            no.textContent = 'Decline';
            no.style.cssText = BUTTON_CSS;
            no.addEventListener('click', () => answer(false));
            row.append(text, yes, no);
            return row;
          }),
        );
        if (asks.size > 0) prompt.open();
        else prompt.close();
      });
      return undefined;
    },
  });
  ctx.on(TradeRequested, (e) => {
    if (e.to !== ctx.self()) return;
    asks.set(e.from, e.name);
    setTimeout(() => asks.delete(e.from), 30_000);
  });
  ctx.on(TradeCancelled, (e) => {
    const self = ctx.self();
    if (self === null || !e.players.includes(self)) return;
    for (const p of e.players) asks.delete(p);
    const text = REASONS[e.reason] ?? `The trade ended (${e.reason}).`;
    ctx.floatText(self, e.reason === 'declined' ? 'Trade declined' : text, '#ffb86b', 1800);
  });
  ctx.on(TradeCompleted, (e) => {
    const self = ctx.self();
    if (self !== null && (e.a === self || e.b === self)) ctx.floatText(self, 'Trade done', '#9fe870', 1500);
  });

  const name = (item: string): string => inventory.item(item)?.name ?? item;
  const sideView = (title: string, s: TradeSide, mine: boolean): HTMLElement => {
    const box = document.createElement('div');
    box.style.cssText = 'flex:1;min-width:140px;border:1px solid #445;border-radius:4px;padding:4px;min-height:90px';
    box.dataset.tradeSide = mine ? 'mine' : 'theirs';
    const h = document.createElement('div');
    h.textContent = `${title}${s.confirmed ? ' (confirmed)' : s.ready ? ' (ready)' : ''}`;
    h.style.cssText = 'font-weight:bold;color:#ffd479;margin-bottom:3px';
    box.append(h);
    s.items.forEach((o, i) => {
      const row = document.createElement('div');
      row.style.cssText = 'display:flex;align-items:center;gap:4px';
      row.dataset.item = o.item;
      const def = inventory.item(o.item);
      if (def?.sprite !== undefined) row.append(ctx.icon(def.sprite, def.animation, 20));
      const t = document.createElement('span');
      t.textContent = `${name(o.item)}${o.count > 1 ? ` x${o.count}` : ''}`;
      row.append(t);
      if (mine) {
        row.title = 'Click to take back';
        row.style.cursor = 'pointer';
        row.addEventListener('click', () => {
          const items = s.items.filter((_, j) => j !== i).map(({ slot, count }) => ({ slot, count }));
          void ctx.send(OfferIntent, { items, currency: s.currency });
        });
      }
      box.append(row);
    });
    const money = document.createElement('div');
    money.style.cssText = 'margin-top:4px;color:#bbc';
    if (mine) {
      const input = document.createElement('input');
      input.type = 'number';
      input.min = '0';
      input.value = String(s.currency);
      input.style.cssText = 'width:70px;background:#11131a;color:#dde;border:1px solid #445';
      input.dataset.tradeCurrency = '';
      input.addEventListener('change', () => {
        const currency = Math.max(0, Math.floor(Number(input.value) || 0));
        void ctx.send(OfferIntent, { items: s.items.map(({ slot, count }) => ({ slot, count })), currency });
      });
      money.append(input, ` ${inventory.currencyName}`);
    } else money.textContent = `${s.currency} ${inventory.currencyName}`;
    box.append(money);
    if (mine) {
      // Drag a bag slot here to offer the whole stack.
      box.addEventListener('dragover', (e) => e.preventDefault());
      box.addEventListener('drop', (e) => {
        e.preventDefault();
        const slot = parseBagSlot(e.dataTransfer?.getData('application/x-tw-slot'));
        const stack = slot === null ? null : (me()?.get(Bag)?.slots[slot] ?? null);
        if (slot === null || stack === null || s.items.some((o) => o.slot === slot)) return;
        const items = [...s.items.map(({ slot: n, count }) => ({ slot: n, count })), { slot, count: stack.count }];
        void ctx.send(OfferIntent, { items, currency: s.currency });
      });
    }
    return box;
  };

  const window = ctx.panel({
    id: 'trade:window',
    title: 'Trade',
    position: 'center',
    mount(el) {
      el.style.cssText = 'min-width:320px;max-width:460px';
      let last = '';
      ctx.onFrame(() => {
        const t = current();
        const key = JSON.stringify(t);
        if (t !== null && last !== '' && last !== 'null' && key === last && !window.isOpen) {
          // The player closed the window with its x.
          void ctx.send(CancelIntent, {});
          last = 'closing';
          return;
        }
        if (key === last) return;
        last = key;
        if (t === null) {
          window.close();
          el.replaceChildren();
          return;
        }
        const title = document.createElement('div');
        title.textContent = `Trading with ${t.partnerName}`;
        title.style.cssText = 'font-weight:bold;margin-bottom:4px';
        const hint = document.createElement('div');
        hint.textContent =
          t.stage === 'offer'
            ? 'Drag items from your bag into your side. Both press Ready, then both Confirm.'
            : 'Both are ready. Check their offer and Confirm.';
        hint.style.cssText = `color:#99a;font-size:${textSize(11)};margin-bottom:4px`;
        const sides = document.createElement('div');
        sides.style.cssText = 'display:flex;gap:6px';
        sides.append(sideView('You give', t.mine, true), sideView(`${t.partnerName} gives`, t.theirs, false));
        const buttons = document.createElement('div');
        buttons.style.cssText = 'display:flex;gap:6px;margin-top:6px;justify-content:flex-end';
        const button = (label: string, onClick: () => void, disabled: boolean) => {
          const b = document.createElement('button');
          b.type = 'button';
          b.textContent = label;
          b.style.cssText = BUTTON_CSS;
          b.disabled = disabled;
          b.addEventListener('click', onClick);
          return b;
        };
        buttons.append(
          button('Ready', () => void ctx.send(ReadyIntent, {}), t.stage !== 'offer' || t.mine.ready),
          button('Confirm', () => void ctx.send(ConfirmIntent, {}), t.stage !== 'confirm' || t.mine.confirmed),
          button('Cancel', () => void ctx.send(CancelIntent, {}), false),
        );
        el.replaceChildren(title, hint, sides, buttons);
        window.open();
      });
      return undefined;
    },
  });

  return { current, request };
});

function parseBagSlot(text: string | undefined): number | null {
  if (text === undefined || text === '') return null;
  try {
    const v: unknown = JSON.parse(text);
    if (typeof v === 'object' && v !== null && 'bag' in v && typeof v.bag === 'number') return v.bag;
  } catch {
    // not a bag slot
  }
  return null;
}
