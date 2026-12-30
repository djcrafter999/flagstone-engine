import type {} from '@flagstone-engine/audio/client';
import { defineClient, type EffectItem, mixColor, multiplyColor, parseColor } from '@flagstone-engine/client';
import { WeatherChanged, type WeatherClientApi, type WeatherDef, weatherItems, weatherModule } from './shared.ts';

declare module '@flagstone-engine/client' {
  interface ClientModuleApis {
    weather: WeatherClientApi;
  }
}

interface Spell {
  readonly id: string;
  readonly def: WeatherDef;
  /** Page clock when it began (fading in) or ended (fading out). */
  readonly at: number;
}

/** The weather module's browser part: list it in `modules` in flagstone.config.ts. */
export const weather = defineClient(weatherModule, (ctx): WeatherClientApi => {
  const kinds = ctx.content('weather');
  const fadeMs = ctx.config.fadeMs;
  let current: Spell | null = null;
  let fading: Spell | null = null;
  let now = 0;

  const fade = (spell: Spell): number => (fadeMs === 0 ? 1 : Math.min(1, Math.max(0, (now - spell.at) / fadeMs)));

  ctx.on(WeatherChanged, (e) => {
    if ((current?.id ?? null) === e.id) return;
    const def = e.id === null ? undefined : kinds.get(e.id);
    fading = e.instant || current === null ? null : { ...current, at: now };
    current = def === undefined || e.id === null ? null : { id: e.id, def, at: e.instant ? now - fadeMs : now };
    if (ctx.has('audio')) ctx.use('audio').loop('weather', current?.def.sound ?? null);
  });

  /** Each spell with how strongly it shows (the old one fades out as the new one fades in). */
  const spells = (): [Spell, number][] => {
    const out: [Spell, number][] = [];
    if (fading !== null) {
      const k = 1 - fade(fading);
      if (k > 0) out.push([fading, k]);
      else fading = null;
    }
    if (current !== null) out.push([current, fade(current)]);
    return out;
  };

  ctx.effect({
    id: 'weather:clouds',
    slot: 'light',
    draw: (frame) => {
      now = frame.nowMs;
      let ambient = 0xffffff;
      if (frame.underRoof) return {};
      for (const [spell, k] of spells()) {
        const c = spell.def.ambient === undefined ? undefined : parseColor(spell.def.ambient);
        if (c !== undefined) ambient = multiplyColor(ambient, mixColor(0xffffff, c, k));
      }
      return ambient === 0xffffff ? {} : { ambient };
    },
  });

  ctx.effect({
    id: 'weather:sky',
    slot: 'screen',
    draw: (frame) => {
      now = frame.nowMs;
      if (frame.underRoof) return [];
      const out: EffectItem[] = [];
      // With less motion rain hangs in the air and fog stays where it is; both still move with the map.
      const ms = ctx.reducedMotion() ? 0 : frame.serverMs;
      for (const [spell, k] of spells()) weatherItems(spell.def, frame, ms, k, out);
      return out;
    },
  });

  return { current: () => current?.id ?? null };
});
