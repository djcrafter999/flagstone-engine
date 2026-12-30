import type { EffectBlend, EffectItem } from '@flagstone-engine/client';
import { ref } from '@flagstone-engine/schema';
import { defineComponent, defineEvent, defineModule } from '@flagstone-engine/sim';
import { z } from 'zod';

const ColorText = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Use a colour like #ffcc88.');
const Pair = z.tuple([z.number(), z.number()]);

/**
 * A cue: play the effect when a broadcast event arrives (`combat:hit`),
 * where the event's field `at` points (an entity ID, or `{x, y, floor}`;
 * `x`, `y`, `floor` fields on the event itself also work with `at: "."`).
 * `when` only plays it if those fields have those values.
 */
export const CueSchema = z.strictObject({
  event: z.string().min(1).describe('A broadcast event, e.g. combat:hit.'),
  at: z
    .string()
    .min(1)
    .default('entity')
    .describe('The event field with the entity ID or tile; "." for the event itself.'),
  when: z
    .record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
    .optional()
    .describe('Only when these event fields have these values.'),
});
export type Cue = z.output<typeof CueSchema>;

/** `content/particles/<name>.json`: an emitter. */
export const ParticleDefSchema = z.strictObject({
  /** Particles per second for a steady emitter (placed, tile, entity). */
  rate: z.number().min(0).max(500).default(10).describe('Particles per second for a steady emitter.'),
  /** Particles in one burst (cues, `burst`). */
  burst: z.number().int().min(1).max(500).default(16).describe('Particles in one burst (cues, `burst`).'),
  lifetimeMs: z.number().int().min(16).max(20_000).default(1000),
  /** Each particle lives up to this fraction shorter or longer. */
  lifetimeSpread: z.number().min(0).max(1).default(0.3),
  /** Tiles per second. */
  speed: z.number().min(0).max(50).default(1).describe('Tiles per second.'),
  speedSpread: z.number().min(0).max(1).default(0.5),
  /** Degrees: 0 is up, 90 right, 180 down. */
  direction: z.number().default(0).describe('Degrees: 0 is up, 90 right, 180 down.'),
  /** Degrees around `direction` particles may go (360: all around). */
  spread: z.number().min(0).max(360).default(360).describe('Degrees around `direction` (360: all around).'),
  /** Tiles per second squared, downwards (negative rises). */
  gravity: z.number().min(-50).max(50).default(0).describe('Tiles per second squared, downwards (negative rises).'),
  /** Size in tiles at birth and at death. */
  size: Pair.default([0.15, 0.05]).describe('Size in tiles at birth and at death.'),
  /** Colours over the particle's life (blended). */
  colors: z.array(ColorText).min(1).default(['#ffffff']).describe("Colours over the particle's life."),
  /** Opacity at birth and at death. */
  alpha: Pair.default([1, 0]).describe('Opacity at birth and at death.'),
  blend: z.enum(['normal', 'add']).default('normal'),
  /** Draw as a soft glow instead of a square. */
  soft: z.boolean().default(false).describe('Draw as a soft glow instead of a square.'),
  /** Draw frames of a sprite instead of squares (`size` scales the frame: 1 is its own size). */
  sprite: z
    .strictObject({ id: ref('sprites'), frames: z.array(z.number().int().min(0)).min(1).default([0]) })
    .optional(),
  /** Where particles start, relative to the tile's centre, in tiles. */
  offset: z.strictObject({ x: z.number(), y: z.number() }).default({ x: 0, y: 0 }),
  /** Particles start anywhere in this area (tiles) around the offset. */
  area: z.strictObject({ w: z.number().min(0), h: z.number().min(0) }).default({ w: 0, h: 0 }),
  /** Drawn also for players who ask their system for less motion; mark effects that tell something. */
  essential: z
    .boolean()
    .default(false)
    .describe('Drawn also for players who ask their system for less motion. For effects that tell something.'),
  /** Bursts on broadcast events. */
  on: z.array(CueSchema).default([]).describe('Bursts on broadcast events.'),
});
export type ParticleDef = z.output<typeof ParticleDefSchema>;

/** The particles module's config: the second element of its `modules` entry. */
export const ParticlesConfigSchema = z.strictObject({
  /** Most particles drawn in one frame; more are skipped. */
  maxParticles: z.number().int().min(0).default(2000).describe('Most particles drawn in one frame; more are skipped.'),
});
export type ParticlesConfig = z.output<typeof ParticlesConfigSchema>;

/** Steady emitters on an entity (placed emitters, `attach`). Sent to everyone who sees it. */
export const Emitters = defineComponent({
  id: 'particles:emitters',
  schema: z.strictObject({ ids: z.array(z.string()) }),
  version: 1,
  persist: false,
  sync: 'observers',
});

/** A burst the server asked for (`burst`). */
export const Burst = defineEvent({
  name: 'particles:burst',
  schema: z.strictObject({
    id: z.string(),
    at: z.union([z.number(), z.strictObject({ x: z.number(), y: z.number(), floor: z.number() })]),
  }),
  broadcast: false,
});

/** The particles module's definition, shared by its server and browser parts. */
export const particlesModule = defineModule({
  id: 'particles',
  version: '0.1.0',
  configSchema: ParticlesConfigSchema,
  components: { Emitters },
  contentTypes: { particles: ParticleDefSchema },
  entityTypes: {
    emitter: z.strictObject({ particles: ref('particles', 'The emitter (content/particles).') }),
  },
  events: { Burst },
  tileProperties: { particles: ref('particles', 'An emitter on every such tile.') },
});

/** Where a cue plays: an entity ID, a tile, or nothing. */
export function cueTarget(cue: Cue, data: unknown): number | { x: number; y: number; floor: number } | undefined {
  if (typeof data !== 'object' || data === null) return undefined;
  const fields = data as Record<string, unknown>;
  for (const [k, v] of Object.entries(cue.when ?? {})) if (fields[k] !== v) return undefined;
  const value = cue.at === '.' ? data : fields[cue.at];
  if (typeof value === 'number') return value;
  if (typeof value === 'object' && value !== null) {
    const p = value as Record<string, unknown>;
    if (typeof p['x'] === 'number' && typeof p['y'] === 'number')
      return { x: p['x'], y: p['y'], floor: typeof p['floor'] === 'number' ? p['floor'] : 0 };
  }
  return undefined;
}

/** A small deterministic hash of integers to 0..1. */
function hash(a: number, b: number, c: number): number {
  let h = Math.imul(a | 0, 0x27d4eb2d) ^ Math.imul(b | 0, 0x165667b1) ^ Math.imul(c | 0, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

const parseHex = (c: string): number => Number.parseInt(c.slice(1), 16);

function colorAt(colors: readonly number[], t: number): number {
  if (colors.length === 1) return colors[0] ?? 0xffffff;
  const pos = Math.min(0.9999, Math.max(0, t)) * (colors.length - 1);
  const i = Math.floor(pos);
  const k = pos - i;
  const a = colors[i] ?? 0xffffff;
  const b = colors[i + 1] ?? a;
  const ch = (s: number): number => Math.round(((a >> s) & 255) * (1 - k) + ((b >> s) & 255) * k);
  return (ch(16) << 16) | (ch(8) << 8) | ch(0);
}

/** An emitter ready to draw: the definition with colours parsed. */
export interface PreparedDef {
  readonly def: ParticleDef;
  readonly colors: readonly number[];
}

/** Parses an emitter's colours once, before drawing it. */
export function prepare(def: ParticleDef): PreparedDef {
  return { def, colors: def.colors.map(parseHex) };
}

/**
 * One particle at time `now` (ms), born at `born`, or nothing if it is not
 * alive. Everything about it comes from `seed` and its index, so every
 * client and every golden image draws the same particles (no state, no
 * `Math.random`).
 */
export function particle(
  p: PreparedDef,
  seed: number,
  index: number,
  born: number,
  now: number,
  origin: { x: number; y: number; floor: number },
): EffectItem | undefined {
  const d = p.def;
  const r = (k: number): number => hash(seed, index, k);
  const life = d.lifetimeMs * (1 + d.lifetimeSpread * (r(1) * 2 - 1));
  const age = now - born;
  if (age < 0 || age >= life) return undefined;
  const t = age / life;
  const s = age / 1000;
  const angle = ((d.direction + (r(2) - 0.5) * d.spread) * Math.PI) / 180;
  const speed = d.speed * (1 + d.speedSpread * (r(3) * 2 - 1));
  const x = origin.x + d.offset.x + (r(4) - 0.5) * d.area.w + Math.sin(angle) * speed * s;
  const y = origin.y + d.offset.y + (r(5) - 0.5) * d.area.h - Math.cos(angle) * speed * s + 0.5 * d.gravity * s * s;
  const size = d.size[0] + (d.size[1] - d.size[0]) * t;
  const alpha = d.alpha[0] + (d.alpha[1] - d.alpha[0]) * t;
  const color = colorAt(p.colors, t);
  const blend: EffectBlend = d.blend;
  if (d.sprite !== undefined) {
    const frames = d.sprite.frames;
    const frame = frames[Math.min(frames.length - 1, Math.floor(t * frames.length))] ?? 0;
    return {
      kind: 'sprite',
      sprite: d.sprite.id,
      frame,
      x,
      y,
      scale: size,
      tint: color,
      alpha,
      blend,
      floor: origin.floor,
    };
  }
  if (d.soft) return { kind: 'circle', x, y, r: size, color, alpha, blend, soft: true, floor: origin.floor };
  return { kind: 'rect', x: x - size / 2, y: y - size / 2, w: size, h: size, color, alpha, blend, floor: origin.floor };
}

/** The particles of a steady emitter alive at `now`: one born every `1000 / rate` ms. */
export function steady(
  p: PreparedDef,
  seed: number,
  now: number,
  origin: { x: number; y: number; floor: number },
  out: EffectItem[],
  limit: number,
): void {
  const d = p.def;
  if (d.rate <= 0) return;
  const every = 1000 / d.rate;
  const longest = d.lifetimeMs * (1 + d.lifetimeSpread);
  // A per-emitter phase, so emitters placed together do not pulse together.
  const phase = hash(seed, 0, 99) * every;
  const last = Math.floor((now - phase) / every);
  const first = Math.max(0, Math.ceil((now - phase - longest) / every));
  for (let i = first; i <= last && out.length < limit; i++) {
    const item = particle(p, seed, i, phase + i * every, now, origin);
    if (item !== undefined) out.push(item);
  }
}

/** The particles of a burst that started at `start`. */
export function burst(
  p: PreparedDef,
  seed: number,
  start: number,
  now: number,
  origin: { x: number; y: number; floor: number },
  out: EffectItem[],
  limit: number,
): boolean {
  let alive = false;
  for (let i = 0; i < p.def.burst && out.length < limit; i++) {
    const item = particle(p, seed, i, start, now, origin);
    if (item !== undefined) {
      alive = true;
      out.push(item);
    }
  }
  return alive || now - start < p.def.lifetimeMs * (1 + p.def.lifetimeSpread);
}

/** The particles module's server API: `ctx.use('particles')`. */
export interface ParticlesApi {
  /** Adds a steady emitter to an entity (it moves with it). */
  attach(entity: number, particles: string): boolean;
  detach(entity: number, particles: string): boolean;
  /** Plays a burst for the players in the instance at an entity or a tile. */
  burst(
    particles: string,
    at: number | { x: number; y: number; floor: number; map: string; instance?: string },
  ): boolean;
}

/** The particles module's browser API. */
export interface ParticlesClientApi {
  /** Plays a burst at an entity or a tile. */
  burst(particles: string, at: number | { x: number; y: number; floor: number }): void;
  /** Particles drawn in the last frame. */
  count(): number;
}
