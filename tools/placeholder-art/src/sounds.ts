/**
 * Placeholder sounds: short synthesized WAV files (8-bit mono, 11025 Hz),
 * the same bytes every run, so games have something to hear before real
 * audio exists. Each comes with a `content/sounds/<name>.json` for the
 * audio module.
 */

/** Sample rate of the placeholder sounds. */
export const SOUND_RATE = 11025;

/** One placeholder sound and the settings its JSON file gets. */
export interface PlaceholderSound {
  readonly name: string;
  readonly description: string;
  readonly channel: 'effects' | 'music' | 'ambient';
  readonly positional: boolean;
  readonly volume: number;
  readonly pitchSpread: number;
  /** Samples in -1..1. */
  readonly samples: (rng: () => number) => Float32Array;
}

/** `content/sounds/<name>.json`, as the audio module reads it. */
export interface PlaceholderSoundFile {
  readonly file: string;
  readonly volume: number;
  readonly pitchSpread: number;
  readonly positional: boolean;
  readonly channel: 'effects' | 'music' | 'ambient';
}

function buffer(seconds: number): Float32Array {
  return new Float32Array(Math.round(seconds * SOUND_RATE));
}

function envelope(i: number, length: number, attack: number, release: number): number {
  const a = Math.min(1, i / Math.max(1, attack * SOUND_RATE));
  const r = Math.min(1, (length - i) / Math.max(1, release * SOUND_RATE));
  return Math.min(a, r);
}

function tone(
  out: Float32Array,
  start: number,
  seconds: number,
  hz: number,
  volume: number,
  shape: 'sine' | 'square' | 'triangle',
): void {
  const from = Math.round(start * SOUND_RATE);
  const length = Math.round(seconds * SOUND_RATE);
  for (let i = 0; i < length && from + i < out.length; i++) {
    const phase = (i * hz) / SOUND_RATE;
    const t = phase - Math.floor(phase);
    const wave =
      shape === 'sine'
        ? Math.sin(2 * Math.PI * phase)
        : shape === 'square'
          ? (t < 0.5 ? 1 : -1) * 0.6
          : 1 - 4 * Math.abs(t - 0.5);
    out[from + i] = (out[from + i] ?? 0) + wave * volume * envelope(i, length, 0.01, seconds * 0.6);
  }
}

const NOTE = (semitones: number): number => 220 * 2 ** (semitones / 12);

function melody(
  notes: readonly (number | null)[],
  beat: number,
  shape: 'sine' | 'triangle',
  bass: readonly number[],
): Float32Array {
  const out = buffer(notes.length * beat);
  notes.forEach((note, i) => {
    if (note !== null) tone(out, i * beat, beat * 0.95, NOTE(note), 0.28, shape);
  });
  const bar = (notes.length * beat) / bass.length;
  bass.forEach((note, i) => {
    tone(out, i * bar, bar, NOTE(note - 12), 0.22, 'sine');
  });
  return out;
}

/** The sounds `--sounds` writes. */
export const PLACEHOLDER_SOUNDS: readonly PlaceholderSound[] = [
  {
    name: 'hit',
    description: 'A short thud with a noisy crack.',
    channel: 'effects',
    positional: true,
    volume: 0.8,
    pitchSpread: 0.15,
    samples: (rng) => {
      const out = buffer(0.18);
      for (let i = 0; i < out.length; i++) {
        const decay = Math.exp(-i / (0.03 * SOUND_RATE));
        const thud = Math.sin((2 * Math.PI * i * (110 - i * 0.02)) / SOUND_RATE);
        out[i] = (thud * 0.7 + (rng() * 2 - 1) * 0.5) * decay;
      }
      return out;
    },
  },
  {
    name: 'pickup',
    description: 'Two rising notes.',
    channel: 'effects',
    positional: true,
    volume: 0.6,
    pitchSpread: 0.05,
    samples: () => {
      const out = buffer(0.22);
      tone(out, 0, 0.09, NOTE(15), 0.5, 'square');
      tone(out, 0.09, 0.13, NOTE(22), 0.5, 'square');
      return out;
    },
  },
  {
    name: 'cast',
    description: 'A rising shimmer.',
    channel: 'effects',
    positional: true,
    volume: 0.7,
    pitchSpread: 0.1,
    samples: (rng) => {
      const out = buffer(0.5);
      for (let i = 0; i < out.length; i++) {
        const t = i / out.length;
        const hz = 300 + 900 * t;
        const phase = (i * (300 + 450 * t)) / SOUND_RATE;
        out[i] =
          (Math.sin(2 * Math.PI * phase) * 0.5 + Math.sin(4 * Math.PI * phase) * 0.2 + (rng() * 2 - 1) * 0.08) *
          envelope(i, out.length, 0.05, 0.25) *
          (0.6 + 0.4 * Math.sin((2 * Math.PI * i * hz) / SOUND_RATE / 50));
      }
      return out;
    },
  },
  {
    name: 'rain',
    description: 'Soft noise that loops.',
    channel: 'ambient',
    positional: false,
    volume: 0.5,
    pitchSpread: 0,
    samples: (rng) => {
      const out = buffer(4);
      let low = 0;
      for (let i = 0; i < out.length; i++) {
        low = low * 0.6 + (rng() * 2 - 1) * 0.4;
        out[i] = low * 0.6 + (rng() < 0.002 ? (rng() * 2 - 1) * 0.6 : 0);
      }
      // Cross-fade the ends so the loop has no click.
      const fade = Math.round(0.2 * SOUND_RATE);
      for (let i = 0; i < fade; i++) {
        const w = i / fade;
        const end = out.length - fade + i;
        out[i] = (out[i] ?? 0) * w + (out[end] ?? 0) * (1 - w);
      }
      return out.subarray(0, out.length - fade);
    },
  },
  {
    name: 'music-town',
    description: 'A calm major tune that loops.',
    channel: 'music',
    positional: false,
    volume: 0.6,
    pitchSpread: 0,
    samples: () =>
      melody([3, 7, 10, 7, 12, 10, 7, null, 5, 8, 12, 8, 10, 7, 3, null], 0.375, 'triangle', [3, 8, 5, 10]),
  },
  {
    name: 'music-cave',
    description: 'A slow minor tune that loops.',
    channel: 'music',
    positional: false,
    volume: 0.6,
    pitchSpread: 0,
    samples: () =>
      melody([0, null, 3, null, 7, 6, 3, null, 0, null, -2, null, 3, 2, 0, null], 0.5, 'sine', [0, -4, -2, 0]),
  },
];

/** A seeded generator (mulberry32), so the files are the same every run. */
function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 8-bit mono PCM WAV bytes for samples in -1..1. */
export function encodeWav(samples: Float32Array, rate = SOUND_RATE): Uint8Array {
  const bytes = new Uint8Array(44 + samples.length);
  const view = new DataView(bytes.buffer);
  const text = (at: number, s: string): void => {
    for (let i = 0; i < s.length; i++) bytes[at + i] = s.charCodeAt(i);
  };
  text(0, 'RIFF');
  view.setUint32(4, 36 + samples.length, true);
  text(8, 'WAVE');
  text(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate, true);
  view.setUint16(32, 1, true);
  view.setUint16(34, 8, true);
  text(36, 'data');
  view.setUint32(40, samples.length, true);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i] ?? 0));
    bytes[44 + i] = Math.round(128 + s * 127);
  }
  return bytes;
}

/** Every placeholder sound: its WAV bytes and its JSON file. */
export function generatePlaceholderSounds(): { name: string; wav: Uint8Array; file: PlaceholderSoundFile }[] {
  return PLACEHOLDER_SOUNDS.map((sound, index) => ({
    name: sound.name,
    wav: encodeWav(sound.samples(seeded(index + 1))),
    file: {
      file: `${sound.name}.wav`,
      volume: sound.volume,
      pitchSpread: sound.pitchSpread,
      positional: sound.positional,
      channel: sound.channel,
    },
  }));
}
