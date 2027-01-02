import { defineClient, textSize } from '@flagstone-engine/client';
import { ChatLine, chatModule, SayIntent } from './shared.ts';
import { speechMs, wrapSpeech } from './speech.ts';

/** The chat module's browser API. */
export interface ChatClientApi {
  /** Sends a line; slash lines run as aliases or commands. */
  submit(line: string): void;
  /** Writes a local-only line into the chat window. */
  print(text: string, color?: string): void;
  /**
   * Adds a tab for a module's channel (`parties:party`): its lines show
   * there and under All, typing in it writes to the channel, and `/<slash>
   * text` writes to it from any tab.
   */
  channel(def: { channel: string; label: string; slash?: string; color?: string }): void;
}

declare module '@flagstone-engine/client' {
  interface ClientModuleApis {
    chat: ChatClientApi;
  }
}

const STYLE = `
.tw-chat { width: 340px; display: flex; flex-direction: column; gap: 2px; font: ${textSize(12)}/1.35 system-ui, sans-serif; }
.tw-chat-tabs { display: flex; flex-wrap: wrap; gap: 2px; }
.tw-chat-tabs button { background: rgba(20,22,30,.75); color: #aab; border: 1px solid #445; border-radius: 4px 4px 0 0; padding: 1px 8px; font: inherit; cursor: pointer; }
.tw-chat-tabs button.active { color: #fff; background: rgba(44,48,64,.95); }
.tw-chat-log { height: 140px; overflow-y: auto; background: rgba(20,22,30,.6); padding: 4px 6px; border-radius: 0 4px 4px 4px; }
.tw-chat-log div { word-wrap: break-word; text-shadow: 0 1px 1px #000; }
.tw-chat-input { background: rgba(20,22,30,.85); border: 1px solid #556; border-radius: 4px; color: #fff; font: inherit; padding: 3px 6px; }
/* Safari zooms the page in on a field with smaller text. */
@media (pointer: coarse) { .tw-chat-input { font-size: max(16px, 1em); } }
`;

const COLORS: Record<string, string> = {
  local: '#f2f2f2',
  global: '#ffd78a',
  whisper: '#e39bff',
  system: '#8ad4ff',
};
interface Tab {
  readonly id: string;
  readonly label: string;
  readonly channel: string;
}
const TABS: readonly Tab[] = [
  { id: 'all', label: 'All', channel: 'local' },
  { id: 'local', label: 'Local', channel: 'local' },
  { id: 'global', label: 'Global', channel: 'global' },
  { id: 'whisper', label: 'Whisper', channel: 'whisper' },
];
/** The slash words of channels that can be off. */
const BUILT_IN: Readonly<Record<string, string>> = {
  g: 'global',
  w: 'whisper',
  t: 'whisper',
  whisper: 'whisper',
  tell: 'whisper',
  r: 'whisper',
};
const REASONS: Record<string, string> = {
  muted: 'You are muted.',
  flood: 'You are sending messages too fast.',
  too_long: 'That message is too long.',
  no_such_player: 'Nobody by that name is online.',
  no_such_channel: 'That channel does not exist.',
  filtered: 'That message was blocked.',
  dead: 'You cannot do that now.',
};
const MAX_LINES = 200;

/** A chat line; its element is made once the chat window is mounted (never in a headless client). */
interface Line {
  readonly channel: string;
  readonly text: string;
  readonly color: string;
  el?: HTMLDivElement;
}

/** The chat window (bottom left): tabs, a log and an input line. Enter to type, Escape to stop. */
export const chat = defineClient(chatModule, (ctx): ChatClientApi => {
  const lines: Line[] = [];
  // Channels the config turns off have no tab and no slash word.
  const off = new Set([...(ctx.config.global ? [] : ['global']), ...(ctx.config.whisper ? [] : ['whisper'])]);
  const tabList: Tab[] = TABS.filter((t) => !off.has(t.channel));
  const colors: Record<string, string> = { ...COLORS };
  const aliases = new Map<string, string>();
  let tab: Tab = tabList[0] ?? { id: 'all', label: 'All', channel: 'local' };
  let tabsEl: HTMLDivElement | undefined;
  let log: HTMLDivElement | undefined;
  let input: HTMLInputElement | undefined;
  let lastWhisperFrom: string | undefined;

  const visible = (channel: string): boolean => tab.id === 'all' || channel === tab.id;
  const lineEl = (line: Line): HTMLDivElement => {
    if (line.el === undefined) {
      line.el = document.createElement('div');
      line.el.textContent = line.text;
      line.el.style.color = line.color;
    }
    line.el.hidden = !visible(line.channel);
    return line.el;
  };
  const append = (channel: string, text: string, color: string): void => {
    const line: Line = { channel, text, color };
    lines.push(line);
    if (lines.length > MAX_LINES) lines.shift()?.el?.remove();
    if (log === undefined) return;
    const atBottom = log.scrollTop + log.clientHeight >= log.scrollHeight - 4;
    log.append(lineEl(line));
    if (atBottom) log.scrollTop = log.scrollHeight;
  };
  const print = (text: string, color = COLORS.system ?? '#8ad4ff'): void => append('system', text, color);

  ctx.on(ChatLine, (l) => {
    const color = colors[l.channel] ?? '#b8f0b0';
    if (l.channel === 'system') return append('system', l.text, color);
    if (l.channel === 'whisper') {
      const mine = l.entity === ctx.self();
      if (!mine) lastWhisperFrom = l.from;
      return append('whisper', mine ? `To ${l.to ?? '?'}: ${l.text}` : `${l.from} whispers: ${l.text}`, color);
    }
    const label =
      l.channel === 'local'
        ? ''
        : `[${tabList.find((t) => t.channel === l.channel && t.id !== 'all')?.label ?? l.channel}] `;
    append(l.channel, `${label}${l.from}: ${l.text}`, color);
    if (l.channel === 'local' && l.entity !== null)
      ctx.floatText(l.entity, wrapSpeech(l.text), '#ffffff', speechMs(l.text));
  });

  const renderTabs = (): void => {
    if (tabsEl === undefined) return;
    const buttons = tabList.map((t) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = t.label;
      b.dataset.tab = t.id;
      b.classList.toggle('active', t === tab);
      b.addEventListener('click', () => {
        tab = t;
        for (const other of buttons) other.classList.toggle('active', other === b);
        for (const l of lines) if (l.el !== undefined) l.el.hidden = !visible(l.channel);
        if (log !== undefined) log.scrollTop = log.scrollHeight;
      });
      return b;
    });
    tabsEl.replaceChildren(...buttons);
  };
  const channel = (def: { channel: string; label: string; slash?: string; color?: string }): void => {
    if (tabList.some((t) => t.id === def.channel)) return;
    tabList.push({ id: def.channel, label: def.label, channel: def.channel });
    if (def.slash !== undefined) aliases.set(def.slash.toLowerCase(), def.channel);
    if (def.color !== undefined) colors[def.channel] = def.color;
    renderTabs();
  };

  const say = (channel: string, text: string, to?: string): void => {
    if (text.trim() === '') return;
    void ctx.send(SayIntent, { channel, text, ...(to === undefined ? {} : { to }) }).then((r) => {
      if (!r.ok) print(REASONS[r.code] ?? `Not sent (${r.code}).`, '#ff8a80');
    });
  };

  const run = (line: string): void => {
    void ctx.command(line).then((r) => {
      for (const out of r.output.split('\n')) print(out, r.ok ? '#c8d0e0' : '#ff8a80');
    });
  };
  const slash = (text: string): void => {
    const [cmd = '', to = ''] = text.slice(1).split(/\s+/);
    const body = text.slice(1 + cmd.length).trim();
    const word = cmd.toLowerCase();
    switch (off.has(BUILT_IN[word] ?? '') ? '' : word) {
      case 'l':
      case 's':
      case 'say':
        say('local', body);
        break;
      case 'g':
        say('global', body);
        break;
      case 'w':
      case 't':
      case 'whisper':
      case 'tell':
        if (to === '') print('Usage: /w <name> <text>');
        else say('whisper', body.slice(to.length).trim(), to);
        break;
      case 'r':
        if (lastWhisperFrom === undefined) print('Nobody has whispered to you yet.');
        else say('whisper', body, lastWhisperFrom);
        break;
      case 'help':
        if (aliases.size > 0)
          print(`Channels: ${[...aliases].map(([alias, channel]) => `/${alias} (${channel})`).join(', ')}.`);
        print(
          `Chat: ${[
            '/l text (local)',
            ...(off.has('global') ? [] : ['/g text (global)']),
            ...(off.has('whisper') ? [] : ['/w name text (whisper)', '/r text (reply)']),
          ].join(', ')}.`,
        );
        run(text);
        break;
      default: {
        const channel = aliases.get(word);
        if (channel !== undefined) {
          say(channel, body);
          break;
        }
        // Everything else is a command (`/help` lists the ones you may run).
        run(text);
      }
    }
  };
  const submit = (line: string): void => {
    const text = line.trim();
    if (text.startsWith('/')) slash(text);
    else if (text !== '') say(tab.channel, text);
  };

  ctx.panel({
    id: 'chat',
    title: 'Chat',
    hud: true,
    position: 'bottom-left',
    mount: (el) => {
      const style = document.createElement('style');
      style.textContent = STYLE;
      const root = document.createElement('div');
      root.className = 'tw-chat';
      const tabs = document.createElement('div');
      tabs.className = 'tw-chat-tabs';
      tabsEl = tabs;
      renderTabs();
      log = document.createElement('div');
      log.className = 'tw-chat-log';
      log.append(...lines.map(lineEl));
      input = document.createElement('input');
      input.className = 'tw-chat-input';
      input.placeholder = 'Press Enter to chat, / for commands';
      input.maxLength = ctx.config.maxLength + 40;
      input.addEventListener('keydown', (e) => {
        e.stopPropagation();
        if (e.key === 'Enter' && input !== undefined) {
          submit(input.value);
          input.value = '';
          input.blur();
        } else if (e.key === 'Escape') input?.blur();
      });
      root.append(tabs, log, input);
      el.append(style, root);
      return undefined;
    },
  });
  ctx.bind('Enter', 'Chat', () => input?.focus());
  ctx.bind('Slash', 'Command', () => {
    if (input === undefined) return;
    const el = input;
    el.value = '';
    el.focus();
    // The key's own '/' may or may not land in the field.
    setTimeout(() => {
      if (!el.value.startsWith('/')) el.value = `/${el.value}`;
    }, 0);
  });

  return { submit, print, channel };
});
