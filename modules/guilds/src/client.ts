import type {} from '@flagstone-engine/chat/client';
import { defineClient, type PanelHandle, textSize } from '@flagstone-engine/client';
import {
  AnswerIntent,
  CreateIntent,
  DisbandIntent,
  GuildInvited,
  guildsModule,
  InviteIntent,
  KickIntent,
  LeaveIntent,
  Membership,
  MotdIntent,
  Roster,
  type RosterView,
  SetRankIntent,
} from './shared.ts';

/** The guilds module's browser API. */
export interface GuildsClientApi {
  /** The player's guild roster, or null. */
  roster(): RosterView | null;
  /** The guild name an entity shows (null: none). */
  guildName(entity: number): string | null;
}

declare module '@flagstone-engine/client' {
  interface ClientModuleApis {
    guilds: GuildsClientApi;
  }
}

const BUTTON_CSS = `background:#1a1d27;color:#dde;border:1px solid #445;border-radius:4px;padding:1px 6px;cursor:pointer;font-size:${textSize(11)}`;
const INPUT_CSS = 'flex:1 1 130px;width:130px;min-width:0;background:#11131a;color:#dde;border:1px solid #445';
const REFUSED_COLOR = '#ff8a80';
/** How long a refusal stays in the window. */
const NOTE_MS = 6000;
const REASONS: Record<string, string> = {
  not_a_player: 'Nobody by that name is online.',
  in_guild: 'Already in a guild.',
  not_in_guild: 'You are not in a guild.',
  not_allowed: 'Your rank does not allow that.',
  guild_full: 'The guild is full.',
  bad_name: "Guild names use letters, digits, spaces, ' _ and -.",
  name_taken: 'That guild name is taken.',
  no_invite: 'That invitation is gone.',
};

/** The guilds module's browser part: list it in `modules` in flagstone.config.ts. */
export const guilds = defineClient(guildsModule, (ctx): GuildsClientApi => {
  const me = () => {
    const id = ctx.self();
    return id === null ? undefined : ctx.entity(id);
  };
  const roster = (): RosterView | null => me()?.get(Roster) ?? null;
  const chat = ctx.has('chat') ? ctx.use('chat') : undefined;
  // Without chat a refusal shows in the guild window, or over the player while that is closed.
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
  const button = (label: string, onClick: () => void): HTMLButtonElement => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    b.style.cssText = BUTTON_CSS;
    b.addEventListener('click', onClick);
    return b;
  };
  /** An input with a button; Enter or the button sends the text. */
  const field = (placeholder: string, label: string, send: (text: string) => void): HTMLElement => {
    const form = document.createElement('form');
    form.style.cssText = 'display:flex;gap:4px;margin:4px 0';
    const input = document.createElement('input');
    input.placeholder = placeholder;
    input.style.cssText = INPUT_CSS;
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Escape') input.blur();
    });
    const go = button(label, () => undefined);
    go.type = 'submit';
    form.append(input, go);
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      if (input.value.trim() !== '') send(input.value.trim());
      input.value = '';
      // Gives the keys back to walking.
      input.blur();
    });
    return form;
  };

  chat?.channel({ channel: 'guilds:guild', label: 'Guild', slash: 'gu', color: '#7dffa8' });

  const asks = new Map<string, string>();
  const prompt = ctx.panel({
    id: 'guilds:invites',
    title: 'Guild invitations',
    position: 'top-right',
    quiet: true,
    mount(el) {
      let last = '';
      ctx.onFrame(() => {
        const key = JSON.stringify([...asks]);
        if (key === last) return;
        last = key;
        el.replaceChildren(
          ...[...asks].map(([guild, text]) => {
            const row = document.createElement('div');
            row.dataset.guildInvite = guild;
            row.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px;align-items:center';
            const span = document.createElement('span');
            span.textContent = text;
            const answer = (accept: boolean) => {
              asks.delete(guild);
              void ctx.send(AnswerIntent, { guild, accept }).then(report);
            };
            row.append(
              span,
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
  ctx.on(GuildInvited, (e) => {
    if (e.to !== ctx.self()) return;
    asks.set(e.guild, `${e.from} invites you to ${e.name}.`);
    setTimeout(() => asks.delete(e.guild), 60_000);
  });

  // The guild window (G): create, or the roster with what your rank may do.
  win = ctx.panel({
    id: 'guilds:window',
    title: 'Guild (G)',
    key: 'KeyG',
    position: 'top-left',
    mount(el) {
      el.style.cssText = 'min-width:min(240px, calc(45vw - 20px));max-height:60vh;overflow:auto';
      const content = document.createElement('div');
      noteEl = document.createElement('div');
      noteEl.setAttribute('role', 'status');
      noteEl.dataset.refusal = '';
      noteEl.hidden = true;
      // Stays in view while a long roster scrolls.
      noteEl.style.cssText = `position:sticky;bottom:0;background:#14161e;color:${REFUSED_COLOR};padding:2px 0`;
      el.append(content, noteEl);
      let last = '';
      ctx.onFrame(() => {
        const r = roster();
        const key = JSON.stringify(r);
        if (key === last) return;
        last = key;
        if (r === null) {
          const none = document.createElement('div');
          none.textContent = 'You are not in a guild.';
          none.style.color = '#99a';
          content.replaceChildren(
            none,
            field('Guild name', 'Create', (name) => void ctx.send(CreateIntent, { name }).then(report)),
          );
          return;
        }
        const mine = r.ranks.findIndex((k) => k.id === r.rank);
        const may = new Set(r.ranks[mine]?.can ?? []);
        const rankName = (id: string) => r.ranks.find((k) => k.id === id)?.name ?? id;
        const title = document.createElement('div');
        title.textContent = `${r.name} (${rankName(r.rank)})`;
        title.dataset.guildName = '';
        title.style.cssText = 'font-weight:bold;color:#7dffa8';
        const motd = document.createElement('div');
        motd.textContent = r.motd;
        motd.style.cssText = 'color:#ccd;font-style:italic;margin:2px 0';
        motd.hidden = r.motd === '';
        const parts: HTMLElement[] = [title, motd];
        for (const m of r.members) {
          const row = document.createElement('div');
          row.dataset.member = m.name;
          row.style.cssText = `display:flex;flex-wrap:wrap;gap:4px;align-items:center;margin:1px 0;opacity:${m.online ? 1 : 0.55}`;
          const label = document.createElement('span');
          label.style.flex = '1';
          label.textContent = `${m.online ? '●' : '○'} ${m.name} - ${rankName(m.rank)}`;
          row.append(label);
          const theirs = r.ranks.findIndex((k) => k.id === m.rank);
          if (theirs > mine && may.has('promote')) {
            const up = r.ranks[theirs - 1];
            if (up !== undefined && (theirs - 1 > mine || mine === 0))
              row.append(button('▲', () => void ctx.send(SetRankIntent, { name: m.name, rank: up.id }).then(report)));
            const down = r.ranks[theirs + 1];
            if (down !== undefined)
              row.append(button('▼', () => void ctx.send(SetRankIntent, { name: m.name, rank: down.id }).then(report)));
          }
          if (theirs > mine && may.has('kick'))
            row.append(button('Kick', () => void ctx.send(KickIntent, { name: m.name }).then(report)));
          parts.push(row);
        }
        if (may.has('invite'))
          parts.push(field('Character name', 'Invite', (name) => void ctx.send(InviteIntent, { name }).then(report)));
        if (may.has('motd'))
          parts.push(field('Message of the day', 'Set', (text) => void ctx.send(MotdIntent, { text }).then(report)));
        const actions = document.createElement('div');
        actions.style.cssText = 'display:flex;gap:4px;margin-top:4px';
        actions.append(button('Leave', () => void ctx.send(LeaveIntent, {}).then(report)));
        if (may.has('disband')) actions.append(button('Disband', () => void ctx.send(DisbandIntent, {}).then(report)));
        parts.push(actions);
        content.replaceChildren(...parts);
      });
      return undefined;
    },
  });

  return {
    roster,
    guildName: (entity) => ctx.entity(entity)?.get(Membership)?.name ?? null,
  };
});
