import { defineClient, type EffectItem, seedOf } from '@flagstone-engine/client';
import {
  Burst,
  cueTarget,
  Emitters,
  type ParticleDef,
  type ParticlesClientApi,
  type PreparedDef,
  particlesModule,
  burst as particlesOfBurst,
  prepare,
  steady,
} from './shared.ts';

declare module '@flagstone-engine/client' {
  interface ClientModuleApis {
    particles: ParticlesClientApi;
  }
}

interface LiveBurst {
  readonly def: PreparedDef;
  readonly seed: number;
  readonly start: number;
  readonly at: number | { x: number; y: number; floor: number };
}

/** The particles module's browser part: list it in `modules` in flagstone.config.ts. */
export const particles = defineClient(particlesModule, (ctx): ParticlesClientApi => {
  const limit = ctx.config.maxParticles;
  const defs = new Map<string, PreparedDef>();
  for (const [id, def] of ctx.content('particles')) defs.set(id, prepare(def as ParticleDef));
  const bursts: LiveBurst[] = [];
  let burstCount = 0;
  /** The page clock of the last frame: bursts start then. */
  let lastNow = 0;
  let drawn = 0;

  /** The effect to draw, if any: with less motion only the essential ones. */
  const shown = (id: string): PreparedDef | undefined => {
    const def = defs.get(id);
    return def !== undefined && (def.def.essential || !ctx.reducedMotion()) ? def : undefined;
  };

  const play = (id: string, at: LiveBurst['at']): void => {
    const def = shown(id);
    if (def === undefined) return;
    burstCount++;
    bursts.push({ def, seed: seedOf(id) ^ Math.imul(burstCount, 0x9e3779b1), start: lastNow, at });
  };

  ctx.on(Burst, (e) => play(e.id, e.at));
  const cues = [...defs].flatMap(([id, p]) => p.def.on.map((cue) => ({ id, cue })));
  if (cues.length > 0)
    ctx.onAnyEvent((name, data) => {
      for (const { id, cue } of cues) {
        if (cue.event !== name) continue;
        const at = cueTarget(cue, data);
        if (at !== undefined) play(id, at);
      }
    });

  const placeOf = (at: LiveBurst['at']): { x: number; y: number; floor: number } | undefined => {
    if (typeof at !== 'number') return { x: at.x + 0.5, y: at.y + 0.5, floor: at.floor };
    const p = ctx.where(at);
    return p === undefined ? undefined : { x: p.x + 0.5, y: p.y + 0.5, floor: p.floor };
  };

  ctx.effect({
    id: 'particles:world',
    slot: 'world',
    draw: (frame) => {
      lastNow = frame.nowMs;
      const out: EffectItem[] = [];
      const b = frame.bounds;
      const near = (x: number, y: number): boolean => x >= b.x0 - 2 && x <= b.x1 + 2 && y >= b.y0 - 2 && y <= b.y1 + 2;
      // Steady emitters run on server time, so every client shows the same particles.
      for (const e of ctx.entities()) {
        const list = e.get(Emitters);
        if (list === undefined || list.ids.length === 0) continue;
        const at = ctx.where(e.id);
        if (at === undefined || !near(at.x, at.y)) continue;
        for (const id of list.ids) {
          const def = shown(id);
          if (def !== undefined)
            steady(
              def,
              seedOf(id) ^ e.id,
              frame.serverMs,
              { x: at.x + 0.5, y: at.y + 0.5, floor: at.floor },
              out,
              limit,
            );
        }
      }
      for (const t of ctx.tilesWith('particles')) {
        if (typeof t.value !== 'string' || !near(t.x, t.y)) continue;
        const def = shown(t.value);
        if (def !== undefined)
          steady(
            def,
            seedOf(`${t.value}@${t.x},${t.y},${t.floor}`),
            frame.serverMs,
            { x: t.x + 0.5, y: t.y + 0.5, floor: t.floor },
            out,
            limit,
          );
      }
      for (let i = bursts.length - 1; i >= 0; i--) {
        const live = bursts[i];
        if (live === undefined) continue;
        const where = placeOf(live.at);
        if (where === undefined || !particlesOfBurst(live.def, live.seed, live.start, frame.nowMs, where, out, limit))
          bursts.splice(i, 1);
      }
      drawn = out.length;
      return out;
    },
  });

  return { burst: play, count: () => drawn };
});
