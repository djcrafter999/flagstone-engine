import type { EffectItem } from '@flagstone-engine/client';
import { ref } from '@flagstone-engine/schema';
import { defineEvent, defineModule } from '@flagstone-engine/sim';
import { z } from 'zod';

const ColorText = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Use a colour like #ffcc88.');

/** `content/weather/<name>.json`: one kind of weather. All parts are optional. */
export const WeatherDefSchema = z.strictObject({
  name: z.string().min(1),
  /** Rain streaks or snowflakes over the view. */
  precipitation: z
    .strictObject({
      kind: z.enum(['rain', 'snow']),
      /** Drops or flakes per 100 x 100 CSS pixels of the view. */
      density: z.number().min(0).max(50).default(4).describe('Drops or flakes per 100 x 100 CSS pixels of the view.'),
      /** Tiles per second downwards. */
      speed: z.number().min(0).max(100).default(12).describe('Tiles per second downwards.'),
      /** Degrees from straight down (wind); positive leans right. */
      angle: z
        .number()
        .min(-60)
        .max(60)
        .default(10)
        .describe('Degrees from straight down (wind); positive leans right.'),
      color: ColorText.default('#a8c0e0'),
      alpha: z.number().min(0).max(1).default(0.6),
      /** Rain: streak length in tiles. Snow: flake size in tiles. */
      size: z
        .number()
        .min(0.01)
        .max(4)
        .default(0.5)
        .describe('Rain: streak length in tiles. Snow: flake size in tiles.'),
    })
    .optional(),
  /** A veil over the view with drifting patches. */
  fog: z
    .strictObject({
      color: ColorText.default('#c8d0d8'),
      /** Opacity of the veil. */
      alpha: z.number().min(0).max(1).default(0.35),
      /** Tiles per second the patches drift. */
      drift: z.number().min(0).max(10).default(0.3),
    })
    .optional(),
  /** Multiplied into the light (clouds): `#b0b8c8` is overcast. Needs nothing else. */
  ambient: ColorText.optional().describe('Multiplied into the light (clouds): #b0b8c8 is overcast.'),
  /** A looping sound while it lasts (the audio module, if enabled). */
  sound: ref('sounds', 'A looping sound while it lasts (audio module).').optional(),
});
export type WeatherDef = z.output<typeof WeatherDefSchema>;

/** `clear` or a weather ID. */
const WeatherChoice = z.union([z.literal('clear'), ref('weather')]);

/** Map property `weather`: one fixed kind, or kinds the server picks among by weight. */
export const MapWeatherSchema = z.union([
  WeatherChoice,
  z.strictObject({
    kinds: z
      .array(z.strictObject({ id: WeatherChoice, weight: z.number().positive().default(1) }))
      .min(1)
      .describe('Kinds the server picks among by weight, e.g. clear 3, rain 1.'),
    /** How long each spell lasts before the server picks again. */
    changeEveryMs: z.number().int().min(1000).default(300_000).describe('How long each spell lasts.'),
  }),
]);
export type MapWeather = z.output<typeof MapWeatherSchema>;

/** The weather module's config: the second element of its `modules` entry. */
export const WeatherConfigSchema = z.strictObject({
  /** How long weather fades in and out on a change. */
  fadeMs: z.number().int().min(0).default(3000).describe('How long weather fades in and out on a change.'),
});
export type WeatherConfig = z.output<typeof WeatherConfigSchema>;

/** The weather of the player's instance (sent on arriving and on each change). */
export const WeatherChanged = defineEvent({
  name: 'weather:changed',
  schema: z.strictObject({ id: z.string().nullable(), instant: z.boolean() }),
  broadcast: false,
});

/** The weather module's definition, shared by its server and browser parts. */
export const weatherModule = defineModule({
  id: 'weather',
  version: '0.1.0',
  optionalDependsOn: ['audio'],
  configSchema: WeatherConfigSchema,
  contentTypes: { weather: WeatherDefSchema },
  events: { WeatherChanged },
  mapProperties: { weather: MapWeatherSchema },
});

/** A small deterministic hash of integers to 0..1. */
function hash(a: number, b: number): number {
  let h = Math.imul(a | 0, 0x27d4eb2d) ^ Math.imul(b | 0, 0x165667b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

const mod = (a: number, n: number): number => ((a % n) + n) % n;
const hex = (c: string): number => Number.parseInt(c.slice(1), 16);

/** The view a weather layer draws over (CSS pixels), anchored to the world so it moves with the map. */
export interface WeatherView {
  readonly width: number;
  readonly height: number;
  /** World pixels to CSS pixels. */
  readonly zoom: number;
  readonly tileSize: number;
  /** The world pixel at the view's top-left (unzoomed). */
  readonly originX: number;
  readonly originY: number;
}

/**
 * The weather's screen items at server time `ms`, scaled by `k` (0..1
 * while fading). A pure function of time and view, like particles.
 */
export function weatherItems(def: WeatherDef, view: WeatherView, ms: number, k: number, out: EffectItem[]): void {
  if (k <= 0) return;
  const tile = view.tileSize * view.zoom;
  const fog = def.fog;
  if (fog !== undefined) {
    const color = hex(fog.color);
    out.push({ kind: 'rect', x: 0, y: 0, w: view.width, h: view.height, color, alpha: fog.alpha * 0.6 * k });
    // Soft patches drifting with the wind, a few tiles wide.
    const cell = tile * 6;
    const drift = (fog.drift * tile * ms) / 1000;
    const ox = view.originX * view.zoom - drift;
    const oy = view.originY * view.zoom;
    const cx0 = Math.floor(ox / cell) - 1;
    const cy0 = Math.floor(oy / cell) - 1;
    for (let cy = cy0; cy <= cy0 + Math.ceil(view.height / cell) + 2; cy++)
      for (let cx = cx0; cx <= cx0 + Math.ceil(view.width / cell) + 2; cx++) {
        const x = cx * cell + hash(cx, cy * 3 + 1) * cell - ox;
        const y = cy * cell + hash(cx, cy * 3 + 2) * cell - oy;
        const r = cell * (0.6 + 0.5 * hash(cx, cy * 3));
        out.push({ kind: 'circle', x, y, r, color, alpha: fog.alpha * 0.8 * k, soft: true });
      }
  }
  const p = def.precipitation;
  if (p === undefined) return;
  const color = hex(p.color);
  // Drops live in a tile-anchored band one screen wide, so they move with the map.
  const w = view.width + tile * 2;
  const h = view.height + tile * 2;
  const count = Math.round(((p.density * view.width * view.height) / 10_000) * k);
  const rad = (p.angle * Math.PI) / 180;
  const fall = (p.speed * tile * ms) / 1000;
  const shiftX = view.originX * view.zoom;
  const shiftY = view.originY * view.zoom;
  for (let i = 0; i < count; i++) {
    const speed = 0.8 + 0.4 * hash(i, 2);
    const d = fall * speed;
    const y = mod(hash(i, 1) * h + d - shiftY, h) - tile;
    if (p.kind === 'rain') {
      const x = mod(hash(i, 0) * w + d * Math.tan(rad) - shiftX, w) - tile;
      const len = p.size * tile;
      out.push({
        kind: 'line',
        x1: x,
        y1: y,
        x2: x - Math.sin(rad) * len,
        y2: y - Math.cos(rad) * len,
        color,
        alpha: p.alpha,
        width: Math.max(1, view.zoom * 0.75),
      });
    } else {
      const sway = Math.sin(ms / 900 + hash(i, 3) * 6.283) * tile * 0.4;
      const x = mod(hash(i, 0) * w + d * Math.tan(rad) + sway - shiftX, w) - tile;
      const r = (p.size * tile * (0.6 + 0.4 * hash(i, 4))) / 2;
      out.push({ kind: 'circle', x, y, r, color, alpha: p.alpha });
    }
  }
}

/** The weather module's server API: `ctx.use('weather')`. */
export interface WeatherApi {
  /** The weather of an instance (null: clear). */
  current(map: string, instance?: string): string | null;
  /** Sets an instance's weather until its next change; false if unknown. */
  set(id: string | null, map: string, instance?: string): boolean;
}

/** The weather module's browser API. */
export interface WeatherClientApi {
  /** The weather where the player is (null: clear). */
  current(): string | null;
}
