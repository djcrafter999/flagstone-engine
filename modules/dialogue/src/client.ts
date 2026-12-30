import { defineClient } from '@flagstone-engine/client';
import { MoveToIntent } from '@flagstone-engine/sim';
import { ChooseIntent, CloseIntent, dialogueModule, OpenDialogue, Talkable, TalkIntent } from './shared.ts';

/** The dialogue module's browser API. */
export interface DialogueClientApi {
  /** Whether an entity has something to say. */
  talkable(entity: number): boolean;
  /** Talks to an entity, walking next to it first if needed. */
  talk(entity: number): void;
  /** Picks an answer of the open dialogue. */
  choose(choice: number): void;
}

declare module '@flagstone-engine/client' {
  interface ClientModuleApis {
    dialogue: DialogueClientApi;
  }
}

/** The second click or key press of a double one doesn't answer a question shown this short a time ago. */
const DOUBLE_CLICK_MS = 500;

/** The answer that a key stands for, from 0: 1 to 9, also on the number pad. */
const answerOf = (code: string): number | null => {
  const digit = /^(?:Digit|Numpad)([1-9])$/.exec(code)?.[1];
  return digit === undefined ? null : Number(digit) - 1;
};

/** Clicks on an NPC with something to say talk instead of targeting it. */
const CLICK_PRIORITY = 10;

/** The dialogue module's browser part: list it in `modules` in flagstone.config.ts. */
export const dialogue = defineClient(dialogueModule, (ctx): DialogueClientApi => {
  const { config } = ctx;
  const me = () => {
    const id = ctx.self();
    return id === null ? undefined : ctx.entity(id);
  };
  const talkable = (id: number): boolean => (ctx.entity(id)?.get(Talkable)?.dialogue ?? null) !== null;
  const distance = (id: number): number => {
    const a = me()?.position;
    const b = ctx.entity(id)?.position;
    if (a === undefined || b === undefined || a.floor !== b.floor) return Number.POSITIVE_INFINITY;
    return Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
  };

  let pending: number | null = null;
  const talk = (id: number): void => {
    if (distance(id) <= config.range) {
      pending = null;
      void ctx.send(TalkIntent, { entity: id });
      return;
    }
    const it = ctx.entity(id)?.position;
    if (it === undefined) return;
    pending = id;
    void ctx.send(MoveToIntent, { x: it.x, y: it.y, floor: it.floor });
  };
  const answer = (choice: number, turn: number | undefined): void => {
    void ctx.send(ChooseIntent, { choice, ...(turn === undefined ? {} : { turn }) });
  };

  ctx.onEntityClick((id) => {
    if (id === ctx.self() || !talkable(id)) return false;
    talk(id);
    return true;
  }, CLICK_PRIORITY);
  ctx.bind('KeyE', 'Talk to the nearest character', () => {
    let best: number | null = null;
    let bestD = Number.POSITIVE_INFINITY;
    for (const e of ctx.entities()) {
      if (e.id === ctx.self() || !talkable(e.id)) continue;
      const d = distance(e.id);
      if (d <= config.range && d < bestD) {
        best = e.id;
        bestD = d;
      }
    }
    if (best !== null) talk(best);
  });
  ctx.onFrame(() => {
    if (pending === null) return;
    if (!talkable(pending)) pending = null;
    else if (distance(pending) <= config.range) talk(pending);
  });

  /** The page on screen, when it came up, and the key that answered the one before. */
  let shownAt = 0;
  let lastKey = '';
  const window = ctx.panel({
    id: 'dialogue:window',
    title: 'Dialogue',
    position: 'center',
    onKey(code) {
      const choice = answerOf(code);
      const open = me()?.get(OpenDialogue) ?? null;
      if (choice === null || open === null) return false;
      // The second press of a double press doesn't answer the page that the first one brought up.
      const twice = code === lastKey && performance.now() - shownAt < DOUBLE_CLICK_MS;
      if (choice < open.choices.length && !twice) {
        lastKey = code;
        answer(choice, open.turn);
      }
      // A number without an answer doesn't cast a skill in the middle of a conversation either.
      return true;
    },
    mount(el) {
      el.style.cssText = 'min-width:280px;max-width:420px';
      let last = '';
      ctx.onFrame(() => {
        const open = me()?.get(OpenDialogue) ?? null;
        const key = JSON.stringify(open);
        if (open !== null && last !== '' && last !== 'null' && key === last && !window.isOpen) {
          // The player closed the window with its x.
          void ctx.send(CloseIntent, {});
          last = 'closing';
          return;
        }
        if (key === last) return;
        last = key;
        if (open === null) {
          lastKey = '';
          window.close();
          el.replaceChildren();
          return;
        }
        const name = document.createElement('div');
        name.textContent = open.name;
        name.style.cssText = 'font-weight:bold;color:#ffd479;margin-bottom:4px';
        name.hidden = open.name === '';
        const text = document.createElement('div');
        text.textContent = open.text;
        text.dataset.dialogueText = '';
        text.style.cssText = 'white-space:pre-wrap;margin-bottom:8px';
        shownAt = performance.now();
        const list = document.createElement('div');
        list.style.cssText = 'display:flex;flex-direction:column;gap:3px';
        open.choices.forEach((c, i) => {
          const b = document.createElement('button');
          b.type = 'button';
          b.textContent = `${i + 1}. ${c}`;
          b.dataset.choice = String(i);
          b.style.cssText =
            'text-align:left;background:#1a1d27;color:#dde;border:1px solid #445;border-radius:4px;padding:3px 6px;cursor:pointer';
          b.addEventListener('click', (event) => {
            if (event.detail > 1 && performance.now() - shownAt < DOUBLE_CLICK_MS) return;
            answer(i, open.turn);
          });
          list.append(b);
        });
        el.replaceChildren(name, text, list);
        window.open();
      });
      return undefined;
    },
  });

  return { talkable, talk, choose: (choice) => answer(choice, me()?.get(OpenDialogue)?.turn) };
});
