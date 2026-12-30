import { defineClient, textSize } from '@flagstone-engine/client';
import { statsMathOf } from './math.ts';
import { LeveledUp, Modifiers, Stats, statsModule, Vitals } from './shared.ts';

/** The stats module's browser API: `ctx.use('stats')` in other client parts. */
export interface StatsClientApi {
  /** The player's own stats, if known yet. */
  own(): {
    level: number;
    xp: number;
    xpToNext: number;
    resources: Record<string, { current: number; max: number }>;
  } | null;
  /** The config's `showLevel`: whether to show levels and XP to players. */
  readonly showLevel: boolean;
}

declare module '@flagstone-engine/client' {
  interface ClientModuleApis {
    stats: StatsClientApi;
  }
}

function bar(color: string): { root: HTMLElement; fill: HTMLElement; text: HTMLElement } {
  const root = document.createElement('div');
  root.style.cssText = `position:relative;width:180px;height:${textSize(12)};background:#0009;border:1px solid #000;border-radius:3px;overflow:hidden`;
  const fill = document.createElement('div');
  fill.style.cssText = `height:100%;width:0;background:${color}`;
  const text = document.createElement('div');
  text.style.cssText = `position:absolute;inset:0;font-size:${textSize(10)};line-height:${textSize(12)};text-align:center;color:#fff;text-shadow:0 0 2px #000`;
  root.append(fill, text);
  return { root, fill, text };
}

/** The stats module's browser part: list it in `modules` in flagstone.config.ts. */
export const stats = defineClient(statsModule, (ctx): StatsClientApi => {
  const config = ctx.config;
  const math = statsMathOf(config);
  const own = (): ReturnType<StatsClientApi['own']> => {
    const self = ctx.self();
    const e = self === null ? undefined : ctx.entity(self);
    const s = e?.get(Stats);
    const v = e?.get(Vitals);
    if (s === undefined) return null;
    // Vitals carry the maxima of public resources only; the others are worked
    // out as the server does, from the owner's stats and modifiers.
    const mods = e?.get(Modifiers)?.list ?? [];
    const resources: Record<string, { current: number; max: number }> = {};
    for (const r of Object.keys(config.resources)) {
      const current = s.resources[r] ?? 0;
      resources[r] = { current, max: v?.bars[r]?.max ?? math.max(s, r, mods) };
    }
    return { level: s.level, xp: s.xp, xpToNext: config.xpCurve(s.level), resources };
  };

  // Own frame: level, resource bars and XP (`showLevel: false`: the bars only).
  ctx.panel({
    id: 'stats:frame',
    title: 'Character',
    hud: true,
    position: 'top-left',
    mount(el) {
      el.style.cssText = 'display:flex;flex-direction:column;gap:3px;padding:6px;background:#0006;border-radius:6px';
      const level = document.createElement('div');
      level.dataset.stat = 'level';
      if (config.showLevel) el.append(level);
      const bars = Object.entries(config.resources).map(([r, def]) => {
        const b = bar(def.color);
        b.root.dataset.stat = r;
        el.append(b.root);
        return { r, ...b };
      });
      const xp = bar('#c9a227');
      xp.root.style.height = '6px';
      xp.text.style.display = 'none';
      xp.root.dataset.stat = 'xp';
      if (config.showLevel) el.append(xp.root);
      let last = '';
      ctx.onFrame(() => {
        const o = own();
        const key = JSON.stringify(o);
        if (key === last) return;
        last = key;
        el.hidden = o === null;
        if (o === null) return;
        level.textContent = `Level ${o.level}`;
        for (const b of bars) {
          const v = o.resources[b.r] ?? { current: 0, max: 0 };
          b.fill.style.width = `${v.max > 0 ? (100 * v.current) / v.max : 0}%`;
          b.text.textContent = `${v.current} / ${v.max}`;
          b.root.dataset.value = `${v.current}/${v.max}`;
        }
        xp.fill.style.width = `${o.xpToNext > 0 ? Math.min(100, (100 * o.xp) / o.xpToNext) : 100}%`;
        xp.root.dataset.value = `${o.xp}/${o.xpToNext}`;
        xp.root.title = `XP ${o.xp} / ${o.xpToNext}`;
      });
      return undefined;
    },
  });

  // Health bars (public resources) over everyone with vitals.
  ctx.decorate((e) => {
    const v = e.get(Vitals);
    if (v === undefined) return undefined;
    const bars = Object.values(v.bars).map((b) => ({ value: b.max > 0 ? b.current / b.max : 0, color: b.color }));
    return bars.length === 0 ? undefined : { bars };
  });

  if (config.showLevel) ctx.on(LeveledUp, (e) => ctx.floatText(e.entity, `Level ${e.level}!`, '#ffd54a', 1500));

  return { own, showLevel: config.showLevel };
});
