import { defineClient, textSize } from '@flagstone-engine/client';
import { Name } from '@flagstone-engine/sim';
import {
  AnswerIntent,
  ChallengeIntent,
  DuelChallenged,
  DuelEnded,
  DuelStarted,
  PvpStatus,
  pvpModule,
  YieldIntent,
} from './shared.ts';

/** The pvp module's browser API. */
export interface PvpClientApi {
  /** The mode where the player stands, and their duel opponent. */
  status(): { mode: 'off' | 'duel' | 'on'; duel: number | null } | null;
  challenge(entity: number): void;
}

declare module '@flagstone-engine/client' {
  interface ClientModuleApis {
    pvp: PvpClientApi;
  }
}

const BUTTON_CSS = `background:#1a1d27;color:#dde;border:1px solid #445;border-radius:4px;padding:1px 6px;cursor:pointer;font-size:${textSize(11)}`;
const LABELS = { off: ['Safe zone', '#7dd87d'], duel: ['Duels only', '#e0c060'], on: ['PvP zone', '#ff6b6b'] } as const;

/** The pvp module's browser part: list it in `modules` in flagstone.config.ts. */
export const pvp = defineClient(pvpModule, (ctx): PvpClientApi => {
  const me = () => {
    const id = ctx.self();
    return id === null ? undefined : ctx.entity(id);
  };
  const status = () => me()?.get(PvpStatus) ?? null;
  const challenge = (entity: number): void => {
    void ctx.send(ChallengeIntent, { entity });
  };
  const button = (label: string, onClick: () => void): HTMLButtonElement => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    b.style.cssText = BUTTON_CSS;
    b.addEventListener('click', onClick);
    return b;
  };

  ctx.bind('KeyB', 'Challenge the nearest player to a duel', () => {
    const here = me()?.position;
    if (here === undefined) return;
    let best: number | null = null;
    let bestD = Number.POSITIVE_INFINITY;
    for (const e of ctx.entities()) {
      if (e.id === ctx.self() || e.get(PvpStatus) === undefined || e.position?.floor !== here.floor) continue;
      const d = Math.max(Math.abs(e.position.x - here.x), Math.abs(e.position.y - here.y));
      if (d <= ctx.config.duel.range && d < bestD) {
        best = e.id;
        bestD = d;
      }
    }
    if (best !== null) challenge(best);
  });

  // Where you stand (HUD, top right): the mode, and Yield while dueling.
  ctx.panel({
    id: 'pvp:status',
    title: 'PvP',
    hud: true,
    position: 'top-right',
    mount(el) {
      el.style.cssText = 'background:rgba(20,22,30,.75);border-radius:4px;padding:3px 6px';
      let last = '';
      ctx.onFrame(() => {
        const s = status();
        const key = JSON.stringify(s);
        if (key === last) return;
        last = key;
        el.hidden = s === null;
        if (s === null) {
          el.replaceChildren();
          return;
        }
        const [text, color] = LABELS[s.mode];
        const label = document.createElement('span');
        label.dataset.pvpMode = s.mode;
        label.textContent = s.duel === null ? text : `Duel: ${ctx.entity(s.duel)?.get(Name)?.name ?? '?'}`;
        label.style.cssText = `color:${s.duel === null ? color : '#ff9a4d'};font-size:${textSize(11)}`;
        el.replaceChildren(label);
        if (s.duel !== null)
          el.append(
            ' ',
            button('Yield', () => void ctx.send(YieldIntent, {})),
          );
      });
      return undefined;
    },
  });

  const asks = new Map<number, string>();
  const prompt = ctx.panel({
    id: 'pvp:challenges',
    title: 'Duel challenges',
    position: 'top-right',
    quiet: true,
    mount(el) {
      let last = '';
      ctx.onFrame(() => {
        const key = JSON.stringify([...asks]);
        if (key === last) return;
        last = key;
        el.replaceChildren(
          ...[...asks].map(([from, name]) => {
            const row = document.createElement('div');
            row.dataset.duelChallenge = String(from);
            row.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px;align-items:center';
            const text = document.createElement('span');
            text.textContent = `${name} challenges you to a duel.`;
            const answer = (accept: boolean) => {
              asks.delete(from);
              void ctx.send(AnswerIntent, { entity: from, accept });
            };
            row.append(
              text,
              button('Fight', () => answer(true)),
              button('Decline', () => answer(false)),
            );
            return row;
          }),
        );
        if (asks.size > 0) prompt.open();
        else prompt.close();
      });
      return undefined;
    },
  });
  ctx.on(DuelChallenged, (e) => {
    if (e.to !== ctx.self()) return;
    asks.set(e.from, e.name);
    setTimeout(() => asks.delete(e.from), ctx.config.duel.requestMs);
  });
  ctx.on(DuelStarted, (e) => {
    for (const p of [e.a, e.b]) ctx.floatText(p, 'Duel!', '#ff9a4d', 1500);
  });
  ctx.on(DuelEnded, (e) => {
    if (e.winner !== null) ctx.floatText(e.winner, 'Wins the duel', '#ffd479', 2000);
  });

  return { status, challenge };
});
