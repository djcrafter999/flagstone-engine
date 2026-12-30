import { defineClient, directionForKey, isTyping } from '@flagstone-engine/client';
import { MoveToIntent, Name } from '@flagstone-engine/sim';
import type {} from '@flagstone-engine/stats/client';
import { Vitals } from '@flagstone-engine/stats/shared';
import { CombatState, combatModule, Died, Hit, Target, TargetIntent } from './shared.ts';

/** The combat module's browser API. */
export interface CombatClientApi {
  /** The player's current target. */
  target(): number | null;
  /** Targets an entity (and walks into range). */
  attack(entity: number): void;
}

declare module '@flagstone-engine/client' {
  interface ClientModuleApis {
    combat: CombatClientApi;
  }
}

/** The combat module's browser part: list it in `modules` in flagstone.config.ts. */
export const combat = defineClient(combatModule, (ctx): CombatClientApi => {
  const { config } = ctx;
  const self = () => {
    const id = ctx.self();
    return id === null ? undefined : ctx.entity(id);
  };
  const target = (): number | null => self()?.get(Target)?.entity ?? null;

  let chasing: number | null = null;
  const inRange = (id: number): boolean => {
    const me = self()?.position;
    const it = ctx.entity(id)?.position;
    return (
      me !== undefined &&
      it !== undefined &&
      me.floor === it.floor &&
      Math.max(Math.abs(me.x - it.x), Math.abs(me.y - it.y)) <= config.range
    );
  };
  const approach = (id: number): void => {
    const me = self()?.position;
    const it = ctx.entity(id)?.position;
    if (me === undefined || it === undefined) return;
    // Walk to the neighbouring tile on our side of the target.
    const x = it.x + Math.sign(me.x - it.x);
    const y = it.y + Math.sign(me.y - it.y);
    void ctx.send(MoveToIntent, { x: x === it.x && y === it.y ? it.x + 1 : x, y, floor: it.floor });
  };
  const attack = (id: number): void => {
    void ctx.send(TargetIntent, { entity: id }).then((r) => {
      if (!r.ok) return;
      chasing = id;
      if (!inRange(id)) approach(id);
    });
  };

  ctx.onEntityClick((id) => {
    const e = ctx.entity(id);
    if (id === ctx.self() || e?.get(Vitals) === undefined || e.get(CombatState)?.dead === true) return false;
    attack(id);
    return true;
  });
  ctx.bind('Escape', 'Clear target', () => {
    chasing = null;
    void ctx.send(TargetIntent, { entity: null });
  });

  // A move order of the player's own (a ground click or a movement key) stops
  // the chase; the target stays, so attacks go on when it is in range again.
  ctx.onTileClick((_tile, button) => {
    if (button === 'primary') chasing = null;
    return false;
  });
  if (typeof window !== 'undefined')
    window.addEventListener('keydown', (event) => {
      if (!isTyping(event.target) && directionForKey(event.code) !== undefined) chasing = null;
    });

  // The server refuses the steps of the dead, so none is drawn.
  const walking = ['core:step', 'core:moveTo'];
  const deadMayWalk = config.deadMayUse.some((prefix) => walking.some((intent) => intent.startsWith(prefix)));
  ctx.canStep(() => {
    const id = ctx.self();
    return deadMayWalk || id === null || ctx.entity(id)?.get(CombatState)?.dead !== true;
  });

  // Keep walking after a target that moves away.
  let lastChase = 0;
  ctx.onFrame((now) => {
    const t = target();
    if (t === null || t !== chasing) {
      chasing = t === null ? null : chasing;
      return;
    }
    if (!inRange(t) && now - lastChase > 400) {
      lastChase = now;
      approach(t);
    }
  });

  ctx.decorate((e) => {
    const s = e.get(CombatState);
    const out: { highlight?: string; labelColor?: string } = {};
    if (e.id === target()) out.highlight = '#ff5050';
    if (s?.dead === true) out.labelColor = '#888888';
    return out;
  });

  ctx.on(Hit, (h) => {
    const mine = h.target === ctx.self();
    ctx.floatText(h.target, String(h.damage), mine ? '#ff6060' : '#ffffff', 900);
  });
  ctx.on(Died, (d) => {
    if (d.entity === ctx.self()) ctx.floatText(d.entity, 'You died', '#ff6060', 2500);
  });

  // Target frame: name, level (unless the stats module hides it) and health of the current target.
  const showLevel = !ctx.has('stats') || ctx.use('stats').showLevel;
  ctx.panel({
    id: 'combat:target',
    title: 'Target',
    hud: true,
    position: 'top-right',
    mount(el) {
      el.style.cssText = 'padding:6px;background:#0006;border-radius:6px;min-width:160px';
      const name = document.createElement('div');
      const barRoot = document.createElement('div');
      barRoot.style.cssText =
        'height:10px;background:#0009;border:1px solid #000;border-radius:3px;overflow:hidden;margin-top:3px';
      const fill = document.createElement('div');
      fill.style.cssText = 'height:100%;background:#e04848;width:0';
      barRoot.append(fill);
      el.append(name, barRoot);
      el.hidden = true;
      let last = '';
      ctx.onFrame(() => {
        const t = target();
        const e = t === null ? undefined : ctx.entity(t);
        const v = e?.get(Vitals);
        const hp = v?.bars.health;
        const key = JSON.stringify([t, e?.get(Name)?.name, v?.level, hp, e?.get(CombatState)?.dead]);
        if (key === last) return;
        last = key;
        el.hidden = e === undefined;
        el.dataset.target = t === null ? '' : String(t);
        name.textContent = `${e?.get(Name)?.name ?? '?'}${v === undefined || !showLevel ? '' : ` (level ${v.level})`}${e?.get(CombatState)?.dead === true ? ' - dead' : ''}`;
        fill.style.width = `${hp === undefined || hp.max === 0 ? 0 : (100 * hp.current) / hp.max}%`;
        el.dataset.health = hp === undefined ? '' : `${hp.current}/${hp.max}`;
      });
      return undefined;
    },
  });

  return { target, attack };
});
