import { defineComponent, defineEvent, defineModule } from '@flagstone-engine/sim';
import { z } from 'zod';

/** A colour as `#rrggbb`. */
export const ColorText = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Use a colour like #ffcc88.');
/** A time of day as `HH:MM` (24 hours). */
export const TimeText = z.string().regex(/^([01]?\d|2[0-3]):[0-5]\d$/, 'Use a time like 07:30 or 21:00.');

/** A light source: on a placed `light`, a tile (`properties.light`) or an entity (`setLight`). */
export const LightSchema = z.strictObject({
  /** Tiles from the centre to where the light ends. */
  radius: z.number().positive().max(32).default(4).describe('Tiles from the centre to where the light ends.'),
  color: ColorText.default('#ffd9a0').describe('Colour of the light.'),
  /** 0 gives nothing, 1 full light at the centre (more saturates). */
  intensity: z.number().min(0).max(2).default(1).describe('0 gives nothing, 1 full light at the centre.'),
  /** How much it wavers, 0..1 (a torch: 0.15). */
  flicker: z.number().min(0).max(1).default(0).describe('How much it wavers, 0..1 (a torch: 0.15).'),
});
export type Light = z.output<typeof LightSchema>;

/** One point of the day's ambient colour: between points the colour blends. */
export const PalettePoint = z.strictObject({ at: TimeText, ambient: ColorText });

/** The day's ambient colours when the config sets none. */
export const DEFAULT_PALETTE: readonly z.output<typeof PalettePoint>[] = [
  { at: '00:00', ambient: '#20284a' },
  { at: '05:00', ambient: '#283458' },
  { at: '06:30', ambient: '#d8a888' },
  { at: '08:00', ambient: '#ffffff' },
  { at: '18:00', ambient: '#ffffff' },
  { at: '19:30', ambient: '#d89878' },
  { at: '21:00', ambient: '#2a3256' },
];

/** The lighting module's config: the second element of its `modules` entry. */
export const LightingConfigSchema = z.strictObject({
  /** Real milliseconds one game day lasts (default 24 minutes). */
  dayLengthMs: z
    .number()
    .int()
    .min(1000)
    .default(24 * 60_000)
    .describe('Real milliseconds one game day lasts (default 24 minutes).'),
  /** The time of day when the world first starts. */
  startTime: TimeText.default('08:00').describe('The time of day when the world first starts.'),
  /** Ambient colours through the day (outdoor maps); white is full daylight. */
  palette: z
    .array(PalettePoint)
    .min(1)
    .default([...DEFAULT_PALETTE])
    .describe('Ambient colours through the day (outdoor maps); white is full daylight.'),
  /** Lighting of maps without a `lighting` property. */
  defaultMap: z
    .enum(['outdoor', 'none'])
    .default('outdoor')
    .describe('Lighting of maps without a `lighting` property: `outdoor` follows the day, `none` is always bright.'),
});
export type LightingConfig = z.output<typeof LightingConfigSchema>;

/** Map property `lighting`: follow the day, stay bright, or a fixed ambient (a cave). */
export const MapLightingSchema = z.union([
  z.literal('outdoor'),
  z.literal('none'),
  z.strictObject({ ambient: ColorText.describe('A fixed ambient colour; #000000 is pitch dark.') }),
]);
export type MapLighting = z.output<typeof MapLightingSchema>;

/** A light on an entity (placed lights, a player's lantern). Sent to everyone who sees the entity. */
export const LightSource = defineComponent({
  id: 'lighting:light',
  schema: z.strictObject({
    radius: z.number(),
    color: z.string(),
    intensity: z.number(),
    flicker: z.number(),
  }),
  version: 1,
  persist: false,
  sync: 'observers',
});

/** The clock's offset from server time (sent on entering and when an admin sets the time). */
export const TimeSet = defineEvent({
  name: 'lighting:time',
  schema: z.strictObject({ offsetMs: z.number() }),
  broadcast: false,
});

/** The lighting module's definition, shared by its server and browser parts. */
export const lightingModule = defineModule({
  id: 'lighting',
  version: '0.1.0',
  configSchema: LightingConfigSchema,
  components: { LightSource },
  entityTypes: { light: LightSchema },
  events: { TimeSet },
  mapProperties: { lighting: MapLightingSchema },
  tileProperties: { light: LightSchema },
});

const DAY_MINUTES = 24 * 60;

/** `HH:MM` to minutes after midnight. */
export function minutesOf(text: string): number {
  const [h = '0', m = '0'] = text.split(':');
  return Number(h) * 60 + Number(m);
}

/** A fraction of the day (0..1) as `HH:MM`. */
export function formatTime(fraction: number): string {
  const minutes = Math.floor((((fraction % 1) + 1) % 1) * DAY_MINUTES + 1e-6) % DAY_MINUTES;
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

/**
 * The time of day (0 = midnight .. 1) at a server time: the start time,
 * plus server time and the offset (admin changes, saved progress), in game
 * days of `dayLengthMs`.
 */
export function dayFraction(serverMs: number, offsetMs: number, config: LightingConfig): number {
  const startMs = (minutesOf(config.startTime) / DAY_MINUTES) * config.dayLengthMs;
  const ms = startMs + serverMs + offsetMs;
  return (((ms % config.dayLengthMs) + config.dayLengthMs) % config.dayLengthMs) / config.dayLengthMs;
}

/** The offset that makes `dayFraction` give `fraction` at `serverMs`. */
export function offsetFor(fraction: number, serverMs: number, config: LightingConfig): number {
  const startMs = (minutesOf(config.startTime) / DAY_MINUTES) * config.dayLengthMs;
  return fraction * config.dayLengthMs - startMs - serverMs;
}

/** The palette's ambient (`#rrggbb` parsed) at a time of day, blending between points. */
export function ambientAt(palette: readonly { at: string; ambient: string }[], fraction: number): number {
  const points = palette
    .map((p) => ({ t: minutesOf(p.at) / DAY_MINUTES, c: Number.parseInt(p.ambient.slice(1), 16) }))
    .sort((a, b) => a.t - b.t);
  const first = points[0];
  const last = points.at(-1);
  if (first === undefined || last === undefined) return 0xffffff;
  let prev = last;
  let next = first;
  for (const p of points) {
    if (p.t <= fraction) prev = p;
    else {
      next = p;
      break;
    }
  }
  if (prev === last && fraction >= last.t) next = first;
  const span = (next.t - prev.t + 1) % 1 || 1;
  const k = (((fraction - prev.t + 1) % 1) / span) % 1;
  const ch = (shift: number): number => Math.round(((prev.c >> shift) & 255) * (1 - k) + ((next.c >> shift) & 255) * k);
  return (ch(16) << 16) | (ch(8) << 8) | ch(0);
}

/**
 * The lighting module's server API: `ctx.use('lighting')`. The time of day
 * is derived from the server tick, so it needs no messages per tick.
 */
export interface LightingApi {
  readonly config: LightingConfig;
  /** The time of day, 0 (midnight) .. 1. */
  fraction(): number;
  /** The time of day as `HH:MM`. */
  time(): string;
  /** Sets the time of day (`HH:MM`) for everyone; false if the text is not a time. */
  setTime(text: string): boolean;
  /** Gives an entity a light that moves with it (null takes it away). */
  setLight(entity: number, light: z.input<typeof LightSchema> | null): boolean;
}

/** The lighting module's browser API. */
export interface LightingClientApi {
  /** The time of day, 0 (midnight) .. 1, as the server keeps it. */
  fraction(): number;
  time(): string;
  /** The current map's ambient colour (0xffffff: no darkness). */
  ambient(): number;
}
