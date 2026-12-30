import { fileRef, ref } from '@flagstone-engine/schema';
import { defineEvent, defineModule } from '@flagstone-engine/sim';
import { z } from 'zod';

/**
 * A cue: play the sound when a broadcast event arrives (`combat:hit`), at
 * the entity or tile the event's field `at` holds (`"."`: the event's own
 * `x`, `y`, `floor`). `when` plays it only if those fields have those values.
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

/** `content/sounds/<name>.json`: a sound (`.wav`, `.ogg`, `.mp3` next to it). */
export const SoundDefSchema = z
  .strictObject({
    /** The file, relative to this JSON file. */
    file: fileRef('The file, relative to this JSON file.').optional(),
    /** Several files: one is picked each time (variations of a footstep). */
    files: z.array(fileRef()).min(1).optional().describe('Several files: one is picked each time.'),
    volume: z.number().min(0).max(1).default(1),
    /** Playback speed varies by up to this fraction each time. */
    pitchSpread: z.number().min(0).max(0.5).default(0).describe('Playback speed varies by up to this fraction.'),
    /** Quieter with distance from the player, panned left and right. */
    positional: z.boolean().default(true).describe('Quieter with distance from the player, panned left and right.'),
    /** Tiles at which a positional sound can no longer be heard. */
    range: z
      .number()
      .positive()
      .max(100)
      .default(12)
      .describe('Tiles at which a positional sound can no longer be heard.'),
    /** Which volume slider controls it. */
    channel: z.enum(['effects', 'music', 'ambient']).default('effects').describe('Which volume slider controls it.'),
    /** Plays on events. */
    on: z.array(CueSchema).default([]).describe('Plays on events.'),
  })
  .refine((s) => s.file !== undefined || s.files !== undefined, {
    message: 'Give `file` (or `files`).',
    path: ['file'],
  });
export type SoundDef = z.output<typeof SoundDefSchema>;

/** Map property `music`: a sound that loops while players are on the map. */
export const MapMusicSchema = z.union([
  ref('sounds', 'A sound that loops while players are on the map.'),
  z.strictObject({ sound: ref('sounds'), volume: z.number().min(0).max(1).default(1) }),
]);

const Level = z.number().min(0).max(1);
/** The audio module's config: the second element of its `modules` entry. */
export const AudioConfigSchema = z.strictObject({
  /** Starting volumes (players change them in the sound window; kept in the browser). */
  volume: Level.default(1),
  musicVolume: Level.default(0.5),
  effectsVolume: Level.default(1),
  ambientVolume: Level.default(0.7),
  /** Most sounds playing at once; more are skipped. */
  maxVoices: z.number().int().min(1).max(64).default(16).describe('Most sounds playing at once; more are skipped.'),
  /** How long music fades from one map's to the next. */
  crossfadeMs: z.number().int().min(0).default(2000).describe("How long music fades from one map's to the next."),
});
export type AudioConfig = z.output<typeof AudioConfigSchema>;

/** A sound the server asked to play (`play`). */
export const PlaySound = defineEvent({
  name: 'audio:play',
  schema: z.strictObject({
    id: z.string(),
    at: z.union([z.number(), z.strictObject({ x: z.number(), y: z.number(), floor: z.number() })]).nullable(),
  }),
  broadcast: false,
});

/** The audio module's definition, shared by its server and browser parts. */
export const audioModule = defineModule({
  id: 'audio',
  version: '0.1.0',
  configSchema: AudioConfigSchema,
  contentTypes: { sounds: SoundDefSchema },
  events: { PlaySound },
  mapProperties: { music: MapMusicSchema },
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

/**
 * Gain and pan of a positional sound heard from `listener`: full at the
 * listener's tile, silent from `range` tiles on, panned by the sideways
 * distance. Sounds on another floor are quieter.
 */
export function placeSound(
  source: { x: number; y: number; floor: number },
  listener: { x: number; y: number; floor: number },
  range: number,
): { gain: number; pan: number } {
  const dx = source.x - listener.x;
  const dy = source.y - listener.y;
  const d = Math.hypot(dx, dy) + Math.abs(source.floor - listener.floor) * 3;
  const t = Math.max(0, 1 - d / range);
  return { gain: t * t, pan: Math.max(-1, Math.min(1, dx / Math.max(1, range / 2))) };
}

/** The audio module's server API: `ctx.use('audio')`. */
export interface AudioApi {
  /**
   * Plays a sound for some players, at an entity, a tile or everywhere.
   * Without `to`: the players in the entity's copy of the map, those on the
   * tile's map in every copy (or only in the copy `instance`), or everyone.
   * False if the sound, entity, map or copy does not exist.
   */
  play(
    id: string,
    at: number | { x: number; y: number; floor: number; map: string; instance?: string } | null,
    to?: readonly number[],
  ): boolean;
}

/** A player's volume settings, 0..1: `volume` is the master, the others apply on top of it. */
export type Volumes = { volume: number; music: number; effects: number; ambient: number };

/** The audio module's browser API. */
export interface AudioClientApi {
  /** Plays a sound at an entity or tile (positional), or everywhere. */
  play(id: string, at?: number | { x: number; y: number; floor: number }): void;
  /** Starts (or with null stops) a named loop, e.g. the weather's rain; fades like music. */
  loop(name: string, id: string | null): void;
  /** Current volumes, 0..1. */
  volumes(): Volumes;
  setVolume(kind: keyof Volumes, value: number): void;
  /** False until the player clicked or pressed a key (browsers block sound before that). */
  unlocked(): boolean;
}
