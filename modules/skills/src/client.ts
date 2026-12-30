import { defineClient, textSize } from '@flagstone-engine/client';
import type {} from '@flagstone-engine/combat/client';
import {
  CastInterrupted,
  Casting,
  HotbarIntent,
  KnownSkills,
  type Skill,
  SkillLanded,
  SkillUsed,
  StatusApplied,
  Statuses,
  shapeTiles,
  skillsModule,
  UseIntent,
} from './shared.ts';

/** The skills module's browser API. */
export interface SkillsClientApi {
  skill(id: string): Skill | undefined;
  /** Uses a skill: entity skills at the combat target, tile skills at `at` (or the tile under the mouse). */
  use(skill: string, at?: { x: number; y: number }): void;
  /** Milliseconds until a skill is ready, as far as this page knows. */
  cooldown(skill: string): number;
}

declare module '@flagstone-engine/client' {
  interface ClientModuleApis {
    skills: SkillsClientApi;
  }
}

const KEYS = ['Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6', 'Digit7', 'Digit8', 'Digit9', 'Digit0'];
const SLOT_CSS =
  'width:36px;height:36px;border:1px solid #556;border-radius:4px;background:#1a1d27;position:relative;display:flex;align-items:center;justify-content:center;cursor:pointer;overflow:hidden';

/** The skills module's browser part: list it in `modules` in flagstone.config.ts. */
export const skills = defineClient(skillsModule, (ctx): SkillsClientApi => {
  const { config } = ctx;
  const content = ctx.content('skills');
  const statusDefs = ctx.content('statuses');
  const me = () => {
    const id = ctx.self();
    return id === null ? undefined : ctx.entity(id);
  };
  const name = (id: string): string => content.get(id)?.name ?? id;

  // The server refuses steps while a status prevents moving, so none is drawn.
  ctx.canStep(
    () =>
      me()
        ?.get(Statuses)
        ?.list.some((s) => statusDefs.get(s.id)?.prevents.includes('move') === true) !== true,
  );

  // Cooldowns as this page saw the skills go off.
  const cooling = new Map<string, { at: number; ms: number }>();
  let global = { at: 0, ms: 0 };
  const cooldown = (id: string): number => {
    const now = performance.now();
    const c = cooling.get(id);
    return Math.max(0, c === undefined ? 0 : c.at + c.ms - now, global.at + global.ms - now);
  };
  ctx.on(SkillUsed, (e) => {
    if (e.caster !== ctx.self()) return;
    const now = performance.now();
    cooling.set(e.skill, { at: now, ms: e.cooldownMs });
    global = { at: now, ms: e.globalMs };
  });

  const toast = (text: string, color = '#ff9e9e'): void => {
    const self = ctx.self();
    if (self !== null) ctx.floatText(self, text, color, 1200);
  };
  const REASONS: Record<string, string> = {
    cooldown: 'Not ready',
    cost: 'Not enough',
    no_target: 'No target',
    bad_target: 'Invalid target',
    out_of_range: 'Out of range',
    no_sight: 'Not in sight',
    prevented: 'Cannot cast now',
    casting: 'Already casting',
    moved: 'Interrupted',
    requires_failed: 'Cannot use now',
  };
  /** The line for a refusal: the skill's own, else the built-in one. */
  const reason = (skill: string, code: string): string | undefined =>
    content.get(skill)?.refusals?.[code] ?? REASONS[code];

  const use = (id: string, at?: { x: number; y: number }): void => {
    const skill = content.get(id);
    if (skill === undefined) return;
    let data: { skill: string; entity?: number; x?: number; y?: number } = { skill: id };
    if (skill.targeting === 'entity') {
      const target = ctx.has('combat') ? ctx.use('combat').target() : null;
      if (target === null) {
        toast(reason(id, 'no_target') ?? 'No target');
        return;
      }
      data = { skill: id, entity: target };
    } else if (skill.targeting !== 'self') {
      const tile = at ?? ctx.pointerTile();
      if (tile === null) {
        toast('Aim with the mouse');
        return;
      }
      data = { skill: id, x: tile.x, y: tile.y };
    }
    void ctx.send(UseIntent, data).then((r) => {
      if (!r.ok) toast(reason(id, r.code) ?? r.code);
    });
  };

  // Keys: self and entity skills go off at once; tile and direction skills show their
  // shape under the mouse while the key is held and go off when it comes up.
  let aiming: string | null = null;
  const preview = (): void => {
    const skill = aiming === null ? undefined : content.get(aiming);
    const pos = me()?.position;
    const tile = ctx.pointerTile();
    if (skill === undefined || pos === undefined || tile === null) {
      ctx.markTiles('aim', []);
      return;
    }
    const inRange =
      skill.targeting === 'direction' || Math.max(Math.abs(tile.x - pos.x), Math.abs(tile.y - pos.y)) <= skill.range;
    ctx.markTiles('aim', shapeTiles(skill.shape, pos, tile), inRange ? '#ffd479' : '#ff6b5e');
  };
  const slotSkill = (i: number): string | null => me()?.get(KnownSkills)?.hotbar[i] ?? null;
  KEYS.slice(0, config.hotbarSize).forEach((code, i) => {
    ctx.bind(
      code,
      `Hotbar slot ${i + 1}`,
      () => {
        const id = slotSkill(i);
        const skill = id === null ? undefined : content.get(id);
        if (id === null || skill === undefined) return;
        if (skill.targeting === 'tile' || skill.targeting === 'direction') aiming = id;
        else use(id);
      },
      () => {
        const id = slotSkill(i);
        if (aiming !== null && aiming === id) use(id);
        aiming = null;
        ctx.markTiles('aim', []);
      },
    );
  });
  ctx.onFrame(() => {
    if (aiming !== null) preview();
  });

  // Where a skill landed flashes for a moment.
  let flashUntil = 0;
  ctx.on(SkillLanded, (e) => {
    const pos = me()?.position;
    if (pos === undefined || e.floor !== pos.floor || e.tiles.length <= 1) return;
    ctx.markTiles('landed', e.tiles, '#ff9a3c');
    flashUntil = performance.now() + 300;
  });
  ctx.onFrame((now) => {
    if (flashUntil !== 0 && now >= flashUntil) {
      flashUntil = 0;
      ctx.markTiles('landed', []);
    }
  });
  ctx.on(CastInterrupted, (e) => {
    if (e.caster === ctx.self()) toast(reason(e.skill, e.reason) ?? 'Interrupted');
  });
  ctx.on(StatusApplied, (e) => {
    const def = statusDefs.get(e.status);
    if (def !== undefined) ctx.floatText(e.entity, def.name, '#c9a2ff', 1000);
  });

  const icon = (id: string, size: number): HTMLElement => {
    const s = content.get(id);
    if (s?.icon !== undefined) return ctx.icon(s.icon.sprite, s.icon.animation, size);
    const el = document.createElement('span');
    el.textContent = name(id).slice(0, 3);
    el.style.fontSize = textSize(11);
    return el;
  };

  ctx.panel({
    id: 'skills:hotbar',
    title: 'Hotbar',
    hud: true,
    position: 'bottom-right',
    mount(el) {
      el.style.cssText = 'display:flex;gap:3px;background:#0009;padding:3px;border-radius:4px';
      const slots = Array.from({ length: config.hotbarSize }, (_, i) => {
        const slot = document.createElement('div');
        slot.style.cssText = SLOT_CSS;
        slot.dataset.slot = String(i);
        slot.addEventListener('dragover', (e) => e.preventDefault());
        slot.addEventListener('drop', (e) => {
          e.preventDefault();
          const id = e.dataTransfer?.getData('application/x-tw-skill');
          if (id !== undefined && id !== '') void ctx.send(HotbarIntent, { slot: i, skill: id });
        });
        slot.addEventListener('click', () => {
          const id = slotSkill(i);
          if (id !== null) use(id);
        });
        slot.addEventListener('contextmenu', (e) => {
          e.preventDefault();
          void ctx.send(HotbarIntent, { slot: i, skill: null });
        });
        return slot;
      });
      el.append(...slots);
      let last = '';
      ctx.onFrame(() => {
        const bar = me()?.get(KnownSkills)?.hotbar ?? [];
        const key = JSON.stringify(bar);
        if (key !== last) {
          last = key;
          slots.forEach((slot, i) => {
            const id = bar[i] ?? null;
            const label = document.createElement('span');
            label.textContent = String((i + 1) % 10);
            label.style.cssText = `position:absolute;left:2px;top:0;font-size:${textSize(9)};color:#99a`;
            const shade = document.createElement('div');
            shade.dataset.cooldown = '';
            shade.style.cssText = 'position:absolute;left:0;right:0;bottom:0;background:#000a;height:0';
            slot.replaceChildren(...(id === null ? [label] : [icon(id, 30), label, shade]));
            slot.dataset.skill = id ?? '';
            slot.title =
              id === null ? 'Empty: drag a skill here (K)' : `${name(id)}\n${content.get(id)?.description ?? ''}`;
          });
        }
        slots.forEach((slot) => {
          const id = slot.dataset.skill;
          const shade = slot.querySelector<HTMLElement>('[data-cooldown]');
          if (id === undefined || id === '' || shade === null) return;
          const left = cooldown(id);
          const total = Math.max(cooling.get(id)?.ms ?? 0, global.ms, 1);
          shade.style.height = `${Math.min(100, (100 * left) / total)}%`;
        });
      });
      return undefined;
    },
  });

  ctx.panel({
    id: 'skills:book',
    title: 'Skills (K)',
    key: 'KeyK',
    position: 'center',
    mount(el) {
      el.style.minWidth = '240px';
      let last = '';
      ctx.onFrame(() => {
        const known = me()?.get(KnownSkills)?.skills ?? [];
        const key = known.join(',');
        if (key === last) return;
        last = key;
        if (known.length === 0) {
          el.textContent = 'No skills yet.';
          return;
        }
        el.replaceChildren(
          ...known.map((id) => {
            const s = content.get(id);
            const row = document.createElement('div');
            row.draggable = true;
            row.dataset.skill = id;
            row.style.cssText = 'display:flex;gap:6px;align-items:center;margin-bottom:4px;cursor:grab';
            row.addEventListener('dragstart', (e) => e.dataTransfer?.setData('application/x-tw-skill', id));
            const text = document.createElement('div');
            const costs = Object.entries(s?.cost ?? {}).map(([r, n]) => `${n} ${r}`);
            const title = document.createElement('b');
            title.textContent = name(id);
            const info = document.createElement('div');
            info.style.color = '#aab';
            info.textContent = [
              s?.description ?? '',
              [
                ...costs,
                s?.cooldownMs ? `${s.cooldownMs / 1000} s cooldown` : '',
                s?.castMs ? `${s.castMs / 1000} s cast` : '',
              ]
                .filter((x) => x !== '')
                .join(', '),
            ]
              .filter((x) => x !== '')
              .join(' - ');
            text.append(title, info);
            const pic = document.createElement('div');
            pic.style.cssText = SLOT_CSS;
            pic.append(icon(id, 30));
            row.append(pic, text);
            return row;
          }),
        );
      });
      return undefined;
    },
  });

  // Cast bar for the player's own casts.
  ctx.panel({
    id: 'skills:castbar',
    title: 'Casting',
    hud: true,
    position: 'bottom-right',
    mount(el) {
      el.style.cssText = `width:200px;height:${textSize(14)};background:#0009;border:1px solid #556;border-radius:3px;position:relative;display:none`;
      const fill = document.createElement('div');
      fill.style.cssText = 'position:absolute;left:0;top:0;bottom:0;background:#c9a2ff;width:0';
      const label = document.createElement('span');
      label.style.cssText = `position:absolute;left:4px;top:-1px;font-size:${textSize(10)}`;
      el.append(fill, label);
      let current = '';
      let started = 0;
      ctx.onFrame((now) => {
        const c = me()?.get(Casting) ?? null;
        const key = c === null ? '' : `${c.skill}@${c.startTick}`;
        if (key !== current) {
          current = key;
          started = now;
        }
        el.style.display = c === null ? 'none' : '';
        if (c === null) return;
        label.textContent = name(c.skill);
        fill.style.width = `${Math.min(100, (100 * (now - started)) / c.ms)}%`;
      });
      return undefined;
    },
  });

  // Status icons: the player's own, and the target's.
  const statusRow = (entity: number | null): HTMLElement[] => {
    const list = entity === null ? [] : (ctx.entity(entity)?.get(Statuses)?.list ?? []);
    return list.map((s) => {
      const def = statusDefs.get(s.id);
      const chip = document.createElement('span');
      chip.dataset.status = s.id;
      chip.style.cssText = `display:inline-flex;align-items:center;gap:2px;background:#2a2340;border:1px solid #6a5a9a;border-radius:3px;padding:0 3px;margin-right:2px;font-size:${textSize(10)}`;
      if (def?.icon !== undefined) chip.append(ctx.icon(def.icon.sprite, def.icon.animation, 16));
      const t = document.createElement('span');
      t.textContent = `${def?.name ?? s.id}${s.stacks > 1 ? ` x${s.stacks}` : ''}${def?.showTime === false ? '' : ` ${Math.ceil(s.leftMs / 1000)}s`}`;
      chip.append(t);
      return chip;
    });
  };
  ctx.panel({
    id: 'skills:statuses',
    title: 'Statuses',
    hud: true,
    position: 'top-left',
    mount(el) {
      const mine = document.createElement('div');
      const theirs = document.createElement('div');
      theirs.style.marginTop = '2px';
      el.append(mine, theirs);
      let last = '';
      ctx.onFrame(() => {
        const target = ctx.has('combat') ? ctx.use('combat').target() : null;
        const self = ctx.self();
        const key = JSON.stringify([
          self === null ? null : ctx.entity(self)?.get(Statuses),
          target,
          target === null ? null : ctx.entity(target)?.get(Statuses),
        ]);
        if (key === last) return;
        last = key;
        mine.replaceChildren(...statusRow(self));
        const row = statusRow(target);
        if (row.length > 0) {
          const label = document.createElement('span');
          label.textContent = 'Target: ';
          label.style.fontSize = textSize(10);
          theirs.replaceChildren(label, ...row);
        } else theirs.replaceChildren();
      });
      return undefined;
    },
  });

  return { skill: (id) => content.get(id), use, cooldown };
});
