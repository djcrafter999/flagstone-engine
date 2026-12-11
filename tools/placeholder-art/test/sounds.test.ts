import { describe, expect, it } from 'vitest';
import { encodeWav, generatePlaceholderSounds, SOUND_RATE } from '../src/index.ts';

describe('placeholder sounds', () => {
  it('are the same bytes every run', () => {
    const a = generatePlaceholderSounds();
    const b = generatePlaceholderSounds();
    expect(a.map((s) => s.name)).toEqual(['hit', 'pickup', 'cast', 'rain', 'music-town', 'music-cave']);
    for (const [i, sound] of a.entries())
      expect(Buffer.from(sound.wav).equals(Buffer.from(b[i]?.wav ?? []))).toBe(true);
  });

  it('are valid 8-bit mono WAV files that are not silent', () => {
    for (const sound of generatePlaceholderSounds()) {
      const view = new DataView(sound.wav.buffer);
      expect(String.fromCharCode(...sound.wav.subarray(0, 4))).toBe('RIFF');
      expect(String.fromCharCode(...sound.wav.subarray(8, 12))).toBe('WAVE');
      expect(view.getUint32(24, true)).toBe(SOUND_RATE);
      expect(view.getUint32(40, true)).toBe(sound.wav.length - 44);
      const loud = sound.wav.subarray(44).some((b) => Math.abs(b - 128) > 20);
      expect(loud, sound.name).toBe(true);
      expect(sound.file.file).toBe(`${sound.name}.wav`);
    }
  });

  it('clamps samples', () => {
    const wav = encodeWav(new Float32Array([2, -2, 0]));
    expect([...wav.subarray(44)]).toEqual([255, 1, 128]);
  });
});
