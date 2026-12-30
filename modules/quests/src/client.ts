import { defineClient } from '@flagstone-engine/client';
import { Flags } from '@flagstone-engine/flags/shared';
import type {} from '@flagstone-engine/inventory/client';
import { Bag } from '@flagstone-engine/inventory/shared';
import type {} from '@flagstone-engine/npc/client';
import {
  AbandonIntent,
  type Objective,
  objectiveNeeded,
  objectiveText,
  QuestCompleted,
  QuestLog,
  QuestProgressed,
  QuestReady,
  QuestStarted,
  questsModule,
} from './shared.ts';

/** The quests module's browser API. */
export interface QuestsClientApi {
  /** Active quest IDs of the player. */
  active(): string[];
  /** The current objectives of an active quest as the log shows them. */
  objectives(quest: string): { text: string; current: number; needed: number }[];
}

declare module '@flagstone-engine/client' {
  interface ClientModuleApis {
    quests: QuestsClientApi;
  }
}

/** The quests module's browser part: list it in `modules` in flagstone.config.ts. */
export const quests = defineClient(questsModule, (ctx): QuestsClientApi => {
  const content = ctx.content('quests');
  const me = () => {
    const id = ctx.self();
    return id === null ? undefined : ctx.entity(id);
  };
  const names = {
    npc: (id: string) => (ctx.has('npc') ? ctx.use('npc').npc(id)?.name : undefined) ?? id,
    item: (id: string) => (ctx.has('inventory') ? ctx.use('inventory').item(id)?.name : undefined) ?? id,
  };
  /** Live count, as the server counts it: items in the bag and flags are read now. */
  const count = (o: Objective, stored: number): number => {
    const self = me();
    if ('collect' in o) {
      const slots = self?.get(Bag)?.slots ?? [];
      return Math.min(
        o.count,
        slots.reduce((n, s) => n + (s?.item === o.collect ? s.count : 0), 0),
      );
    }
    if ('flag' in o) return Math.min(o.count, Math.max(0, self?.get(Flags)?.values[o.flag] ?? 0));
    return Math.min(objectiveNeeded(o), stored);
  };
  const active = (): string[] => Object.keys(me()?.get(QuestLog)?.active ?? {});
  const objectives = (id: string) => {
    const a = me()?.get(QuestLog)?.active[id];
    const q = content.get(id);
    if (a === undefined || q === undefined) return [];
    return (q.stages[a.stage]?.objectives ?? []).map((o, i) => ({
      text: objectiveText(o, names),
      current: count(o, a.progress[i] ?? 0),
      needed: objectiveNeeded(o),
    }));
  };
  const line = (o: { text: string; current: number; needed: number }): HTMLElement => {
    const el = document.createElement('div');
    const done = o.current >= o.needed;
    el.textContent = `${done ? '✓' : '•'} ${o.text}${o.needed > 1 ? ` ${o.current}/${o.needed}` : ''}`;
    el.style.color = done ? '#9fe870' : '#ccd';
    return el;
  };
  /** Changes when anything the log shows changes. */
  const stateKey = (): string => {
    const self = me();
    return JSON.stringify([self?.get(QuestLog), self?.get(Bag)?.slots, self?.get(Flags)]);
  };

  /** Whether the tracker lists a quest on the current map. */
  const tracked = (id: string): boolean => {
    const where = content.get(id)?.tracker ?? true;
    return typeof where === 'boolean' ? where : where.includes(ctx.map()?.id ?? '');
  };

  ctx.panel({
    id: 'quests:tracker',
    title: 'Quests',
    hud: true,
    position: 'top-right',
    mount(el) {
      el.style.cssText = 'background:#0009;border-radius:4px;padding:4px 8px;min-width:160px';
      let last = '';
      ctx.onFrame(() => {
        const key = `${ctx.map()?.id ?? ''} ${stateKey()}`;
        if (key === last) return;
        last = key;
        const ids = active().filter(tracked);
        el.style.display = ids.length === 0 ? 'none' : '';
        el.replaceChildren(
          ...ids.flatMap((id) => {
            const title = document.createElement('div');
            title.textContent = content.get(id)?.name ?? id;
            title.style.cssText = 'font-weight:bold;color:#ffd479;margin-top:2px';
            title.dataset.quest = id;
            return [title, ...objectives(id).map(line)];
          }),
        );
      });
      return undefined;
    },
  });

  ctx.panel({
    id: 'quests:log',
    title: 'Quest log (L)',
    key: 'KeyL',
    position: 'center',
    mount(el) {
      el.style.minWidth = '260px';
      let last = '';
      ctx.onFrame(() => {
        const key = stateKey();
        if (key === last) return;
        last = key;
        const log = me()?.get(QuestLog);
        const parts: HTMLElement[] = [];
        for (const id of active()) {
          const q = content.get(id);
          const box = document.createElement('div');
          box.style.cssText = 'margin-bottom:8px';
          const head = document.createElement('div');
          head.style.cssText = 'display:flex;justify-content:space-between;gap:8px';
          const title = document.createElement('b');
          title.textContent = q?.name ?? id;
          const abandon = document.createElement('button');
          abandon.type = 'button';
          abandon.dataset.abandon = id;
          abandon.textContent = 'Abandon';
          abandon.addEventListener('click', () => void ctx.send(AbandonIntent, { quest: id }));
          head.append(title, abandon);
          const desc = document.createElement('div');
          desc.textContent = q?.description ?? '';
          desc.style.color = '#aab';
          const stage = q?.stages[log?.active[id]?.stage ?? 0]?.text;
          const stageEl = document.createElement('div');
          stageEl.textContent = stage ?? '';
          box.append(head, desc, stageEl, ...objectives(id).map(line));
          parts.push(box);
        }
        const done = Object.keys(log?.done ?? {});
        if (done.length > 0) {
          const h = document.createElement('div');
          h.textContent = 'Completed';
          h.style.cssText = 'color:#889;margin-top:4px';
          parts.push(h, ...done.map((id) => line({ text: content.get(id)?.name ?? id, current: 1, needed: 1 })));
        }
        if (parts.length === 0) {
          const none = document.createElement('div');
          none.textContent = 'No quests yet.';
          none.style.color = '#889';
          parts.push(none);
        }
        el.replaceChildren(...parts);
      });
      return undefined;
    },
  });

  const toast = (text: string, color: string): void => {
    const self = ctx.self();
    if (self !== null) ctx.floatText(self, text, color, 2000);
  };
  const questName = (id: string): string => content.get(id)?.name ?? id;
  ctx.on(QuestStarted, (e) => {
    if (e.entity === ctx.self()) toast(`Quest: ${questName(e.quest)}`, '#ffd479');
  });
  ctx.on(QuestProgressed, (e) => {
    if (e.entity === ctx.self() && e.needed > 1) toast(`${e.current}/${e.needed}`, '#ffd479');
  });
  ctx.on(QuestReady, (e) => {
    if (e.entity === ctx.self()) toast(`${questName(e.quest)}: ready to turn in`, '#9fe870');
  });
  ctx.on(QuestCompleted, (e) => {
    if (e.entity === ctx.self()) toast(`${questName(e.quest)} complete!`, '#9fe870');
  });

  return { active, objectives: (id) => objectives(id) };
});
