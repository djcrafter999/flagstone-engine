import { defineClient, type EffectLight, hash01, parseColor } from '@flagstone-engine/client';
import {
  ambientAt,
  dayFraction,
  formatTime,
  type LightingClientApi,
  LightSchema,
  LightSource,
  lightingModule,
  MapLightingSchema,
  TimeSet,
} from './shared.ts';

declare module '@flagstone-engine/client' {
  interface ClientModuleApis {
    lighting: LightingClientApi;
  }
}

/** Smooth noise 0..1 over time for flicker, a different phase per light. */
function wobble(seed: number, ms: number): number {
  const t = ms / 1000;
  const a = hash01(seed) * 6.283;
  const b = hash01(seed, 1) * 6.283;
  return 0.5 + 0.3 * Math.sin(t * 7.1 + a) + 0.2 * Math.sin(t * 13.3 + b);
}

/** The lighting module's browser part: list it in `modules` in flagstone.config.ts. */
export const lighting = defineClient(lightingModule, (ctx): LightingClientApi => {
  const { config } = ctx;
  let offsetMs = 0;
  ctx.on(TimeSet, (e) => {
    offsetMs = e.offsetMs;
  });
  const fraction = (): number => dayFraction(ctx.clock(), offsetMs, config);

  const ambient = (): number => {
    const raw = ctx.map()?.properties['lighting'];
    const parsed = MapLightingSchema.safeParse(raw ?? config.defaultMap);
    const mode = parsed.success ? parsed.data : config.defaultMap;
    if (mode === 'none') return 0xffffff;
    if (mode === 'outdoor') return ambientAt(config.palette, fraction());
    return parseColor(mode.ambient) ?? 0xffffff;
  };

  const tileLight = (value: unknown) => {
    const parsed = LightSchema.safeParse(value);
    return parsed.success ? parsed.data : undefined;
  };

  ctx.effect({
    id: 'lighting:light',
    slot: 'light',
    draw: (frame) => {
      const amb = ambient();
      if (amb === 0xffffff) return { ambient: amb };
      const lights: EffectLight[] = [];
      const still = ctx.reducedMotion();
      const add = (
        x: number,
        y: number,
        floor: number,
        l: { radius: number; color: string; intensity: number; flicker: number },
        seed: number,
      ): void => {
        if (l.intensity <= 0 || l.radius <= 0) return;
        const b = frame.bounds;
        if (x + l.radius < b.x0 || x - l.radius > b.x1 || y + l.radius < b.y0 || y - l.radius > b.y1) return;
        // With less motion a flickering light burns steadily at its middle brightness.
        const flicker = l.flicker > 0 ? 1 - l.flicker * (still ? 0.5 : wobble(seed, frame.serverMs)) : 1;
        lights.push({
          x,
          y,
          floor,
          radius: l.radius * (l.flicker > 0 ? 0.97 + 0.03 * flicker : 1),
          color: parseColor(l.color) ?? 0xffffff,
          intensity: l.intensity * flicker,
        });
      };
      for (const e of ctx.entities()) {
        const l = e.get(LightSource);
        if (l === undefined) continue;
        const at = ctx.where(e.id);
        if (at !== undefined) add(at.x + 0.5, at.y + 0.5, at.floor, l, e.id);
      }
      for (const t of ctx.tilesWith('light')) {
        const l = tileLight(t.value);
        if (l !== undefined) add(t.x + 0.5, t.y + 0.5, t.floor, l, t.x * 7919 + t.y * 104729 + t.floor);
      }
      return { ambient: amb, lights };
    },
  });

  return { fraction, time: () => formatTime(fraction()), ambient };
});
