import type {} from '@flagstone-engine/chat/client';
import { defineClient, type PanelHandle, textSize } from '@flagstone-engine/client';
import type {} from '@flagstone-engine/stats/client';
import {
  AnswerIntent,
  InviteIntent,
  KickIntent,
  LeaveIntent,
  PartyFrame,
  PartyInvited,
  type PartyView,
  PromoteIntent,
  partiesModule,
} from './shared.ts';

/** The parties module's browser API. */
export interface PartiesClientApi {
  /** The player's party, or null. */
  current(): PartyView | null;
  invite(name: string): void;
}

declare module '@flagstone-engine/client' {
  interface ClientModuleApis {
    parties: PartiesClientApi;
  }
}

const BUTTON_CSS = `background:#1a1d27;color:#dde;border:1px solid #445;border-radius:4px;padding:1px 6px;cursor:pointer;font-size:${textSize(11)}`;
const REFUSED_COLOR = '#ff8a80';
/** How long a refusal stays in the window. */
const NOTE_MS = 6000;
const REASONS: Record<string, string> = {
  not_a_player: 'Nobody by that name is online.',
  in_party: 'They are already in a party.',
  not_leader: 'Only the leader can do that.',
  party_full: 'The party is full.',
  no_invite: 'That invitation is gone.',
};

/** The parties module's browser part: list it in `modules` in flagstone.config.ts. */
export const parties = defineClient(partiesModule, (ctx): PartiesClientApi => {
  const me = () => {
    const id = ctx.self();
    return id === null ? undefined : ctx.entity(id);
  };
  const current = (): PartyView | null => me()?.get(PartyFrame) ?? null;
  const chat = ctx.has('chat') ? ctx.use('chat') : undefined;
  // Without stats there is no level and no health to show.
  const hasStats = ctx.has('stats');
  const showLevel = hasStats && ctx.use('stats').showLevel;
  // Without chat a refusal shows in the party window, or over the player while that is closed.
  let win: PanelHandle | undefined;
  let noteEl: HTMLElement | undefined;
  let noteTimer: ReturnType<typeof setTimeout> | undefined;
  const note = (text: string): void => {
    if (noteEl === undefined) return;
    clearTimeout(noteTimer);
    noteEl.textContent = text;
    noteEl.hidden = text === '';
    if (text !== '') noteTimer = setTimeout(() => note(''), NOTE_MS);
  };
  const report = (r: { ok: boolean; code?: string }): void => {
    if (r.ok) {
      note('');
      return;
    }
    const text = REASONS[r.code ?? ''] ?? `Refused (${r.code ?? '?'}).`;
    const self = ctx.self();
    if (chat !== undefined) chat.print(text, REFUSED_COLOR);
    else if (win?.isOpen === true) note(text);
    else if (self !== null) ctx.floatText(self, text, REFUSED_COLOR, 2500);
  };
  const invite = (name: string): void => {
    if (name.trim() !== '') void ctx.send(InviteIntent, { name: name.trim() }).then(report);
  };
  const button = (label: string, onClick: () => void): HTMLButtonElement => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    b.style.cssText = BUTTON_CSS;
    b.addEventListener('click', onClick);
    return b;
  };

  chat?.channel({ channel: 'parties:party', label: 'Party', slash: 'p', color: '#8fd3ff' });

  // Member frames (HUD): name, level and a health bar per other member.
  ctx.panel({
    id: 'parties:frames',
    title: 'Party',
    hud: true,
    position: 'top-left',
    mount(el) {
      el.style.cssText = 'background:rgba(20,22,30,.75);border-radius:4px;padding:3px 6px';
      el.hidden = true;
      let last = '';
      ctx.onFrame(() => {
        const party = current();
        const key = JSON.stringify(party);
        if (key === last) return;
        last = key;
        el.hidden = party === null;
        if (party === null) {
          el.replaceChildren();
          return;
        }
        el.replaceChildren(
          ...party.members
            .filter((m) => m.entity !== ctx.self())
            .map((m) => {
              const row = document.createElement('div');
              row.dataset.member = m.name;
              row.style.cssText = `width:150px;margin:2px 0;overflow-wrap:anywhere;opacity:${m.near ? 1 : 0.55}`;
              const label = document.createElement('div');
              label.textContent = `${m.entity === party.leader ? '★ ' : ''}${m.name}${showLevel ? `  Lv ${m.level}` : ''}`;
              label.style.cssText = `font-size:${textSize(11)}`;
              row.append(label);
              if (!hasStats) return row;
              const bar = document.createElement('div');
              bar.style.cssText = 'height:5px;background:#333;border-radius:2px;overflow:hidden';
              const fill = document.createElement('div');
              const share = m.maxHealth > 0 ? m.health / m.maxHealth : 0;
              fill.style.cssText = `height:100%;width:${Math.round(share * 100)}%;background:#d9534f`;
              bar.append(fill);
              row.append(bar);
              return row;
            }),
        );
      });
      return undefined;
    },
  });

  // Invitations: one line each with Accept / Decline.
  const asks = new Map<number, string>();
  const prompt = ctx.panel({
    id: 'parties:invites',
    title: 'Party invitations',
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
            row.dataset.partyInvite = String(from);
            row.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px;align-items:center';
            const text = document.createElement('span');
            text.textContent = `${name} invites you to a party.`;
            const answer = (accept: boolean) => {
              asks.delete(from);
              void ctx.send(AnswerIntent, { entity: from, accept }).then(report);
            };
            row.append(
              text,
              button('Join', () => answer(true)),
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
  ctx.on(PartyInvited, (e) => {
    if (e.to !== ctx.self()) return;
    asks.set(e.from, e.name);
    setTimeout(() => asks.delete(e.from), 60_000);
  });

  // The party window (P): invite by name, leave; the leader kicks and promotes.
  win = ctx.panel({
    id: 'parties:window',
    title: 'Party (P)',
    key: 'KeyP',
    position: 'top-left',
    mount(el) {
      const form = document.createElement('form');
      form.style.cssText = 'display:flex;flex-wrap:wrap;gap:4px;margin-bottom:4px';
      const name = document.createElement('input');
      name.placeholder = 'Character name';
      name.style.cssText = 'flex:1 1 120px;width:120px;min-width:0;background:#11131a;color:#dde;border:1px solid #445';
      name.addEventListener('keydown', (e) => {
        e.stopPropagation();
        if (e.key === 'Escape') name.blur();
      });
      const go = button('Invite', () => undefined);
      go.type = 'submit';
      form.append(name, go);
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        invite(name.value);
        name.value = '';
        // Gives the keys back to walking.
        name.blur();
      });
      const list = document.createElement('div');
      noteEl = document.createElement('div');
      noteEl.setAttribute('role', 'status');
      noteEl.dataset.refusal = '';
      noteEl.hidden = true;
      noteEl.style.cssText = `color:${REFUSED_COLOR};margin-bottom:4px`;
      el.append(form, noteEl, list);
      let last = '';
      ctx.onFrame(() => {
        const party = current();
        const key = JSON.stringify(party);
        if (key === last) return;
        last = key;
        if (party === null) {
          const none = document.createElement('div');
          none.textContent = 'You are not in a party.';
          none.style.color = '#99a';
          list.replaceChildren(none);
          return;
        }
        const leading = party.leader === ctx.self();
        const rows = party.members.map((m) => {
          const row = document.createElement('div');
          row.style.cssText = 'display:flex;flex-wrap:wrap;gap:4px;align-items:center;margin:2px 0';
          const label = document.createElement('span');
          label.textContent = `${m.entity === party.leader ? '★ ' : ''}${m.name}${showLevel ? ` (Lv ${m.level})` : ''}`;
          label.style.flex = '1';
          row.append(label);
          if (leading && m.entity !== ctx.self())
            row.append(
              button('Lead', () => void ctx.send(PromoteIntent, { entity: m.entity }).then(report)),
              button('Kick', () => void ctx.send(KickIntent, { entity: m.entity }).then(report)),
            );
          return row;
        });
        const loot = document.createElement('div');
        loot.textContent = `Loot: ${party.loot === 'ffa' ? 'shared' : 'in turn'}.${chat === undefined ? '' : ' Chat: /p text.'}`;
        loot.style.cssText = `color:#99a;font-size:${textSize(11)}`;
        list.replaceChildren(
          ...rows,
          loot,
          button('Leave party', () => void ctx.send(LeaveIntent, {}).then(report)),
        );
      });
      return undefined;
    },
  });

  return { current, invite };
});
