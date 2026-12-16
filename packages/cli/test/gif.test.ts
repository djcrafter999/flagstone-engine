import { describe, expect, it } from 'vitest';
import { encodeGif, type GifFrame } from '../src/gif.ts';

/** A plain GIF reader for the test: the frames as palette indices, drawn over each other. */
function decode(gif: Uint8Array): {
  width: number;
  height: number;
  palette: number[];
  frames: Uint8Array[];
  delays: number[];
} {
  let p = 6;
  const u16 = () => {
    const v = (gif[p] ?? 0) | ((gif[p + 1] ?? 0) << 8);
    p += 2;
    return v;
  };
  const width = u16();
  const height = u16();
  const flags = gif[p] ?? 0;
  p += 3;
  const palette = [...gif.subarray(p, p + 3 * (2 << (flags & 7)))];
  p += palette.length;
  const frames: Uint8Array[] = [];
  const delays: number[] = [];
  let canvas = new Uint8Array(width * height);
  let transparent = -1;
  for (;;) {
    const kind = gif[p++];
    if (kind === 0x3b) break;
    if (kind === 0x21) {
      const label = gif[p++];
      if (label === 0xf9) {
        transparent = (gif[p + 1] ?? 0) & 1 ? (gif[p + 4] ?? 0) : -1;
        delays.push(((gif[p + 2] ?? 0) | ((gif[p + 3] ?? 0) << 8)) * 10);
      }
      while ((gif[p] ?? 0) !== 0) p += (gif[p] ?? 0) + 1;
      p++;
      continue;
    }
    expect(kind).toBe(0x2c);
    const x0 = u16();
    const y0 = u16();
    const w = u16();
    const h = u16();
    p++;
    const min = gif[p++] ?? 8;
    const data: number[] = [];
    while ((gif[p] ?? 0) !== 0) {
      const n = gif[p] ?? 0;
      data.push(...gif.subarray(p + 1, p + 1 + n));
      p += n + 1;
    }
    p++;
    // LZW decode.
    const clear = 1 << min;
    let size = min + 1;
    let dict: number[][] = [];
    const reset = () => {
      dict = Array.from({ length: clear + 2 }, (_, i) => [i]);
      size = min + 1;
    };
    reset();
    const out: number[] = [];
    let bit = 0;
    let prev: number[] | undefined;
    for (;;) {
      let code = 0;
      for (let i = 0; i < size; i++, bit++) code |= (((data[bit >> 3] ?? 0) >> (bit & 7)) & 1) << i;
      if (code === clear) {
        reset();
        prev = undefined;
        continue;
      }
      if (code === clear + 1) break;
      const entry = dict[code] ?? (prev === undefined ? [] : [...prev, prev[0] ?? 0]);
      out.push(...entry);
      if (prev !== undefined) dict.push([...prev, entry[0] ?? 0]);
      if (dict.length === 1 << size && size < 12) size++;
      prev = entry;
    }
    expect(out.length).toBe(w * h);
    canvas = canvas.slice();
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const v = out[y * w + x] ?? 0;
        if (v !== transparent) canvas[(y0 + y) * width + x0 + x] = v;
      }
    frames.push(canvas);
  }
  return { width, height, palette, frames, delays };
}

function frame(
  width: number,
  height: number,
  colour: (x: number, y: number) => [number, number, number],
  delayMs = 100,
): GifFrame {
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const [r, g, b] = colour(x, y);
      rgba.set([r, g, b, 255], (y * width + x) * 4);
    }
  return { width, height, rgba, delayMs };
}

const rgbAt = (d: ReturnType<typeof decode>, f: number, x: number, y: number): number[] => {
  const i = d.frames[f]?.[y * d.width + x] ?? 0;
  return d.palette.slice(i * 3, i * 3 + 3);
};

describe('encodeGif', () => {
  it('keeps a few colours exactly, and later frames show only what changed', () => {
    const colours: [number, number, number][] = [
      [16, 24, 32],
      [200, 40, 40],
      [40, 200, 72],
      [248, 248, 248],
    ];
    const frames = [0, 1, 2].map((f) =>
      frame(
        40,
        30,
        (x, y) =>
          x >= 10 + f * 5 && x < 16 + f * 5 && y >= 10 && y < 16
            ? (colours[1] ?? [0, 0, 0])
            : (colours[(x >> 3) % 4 === 1 ? 2 : (y >> 3) % 2 === 0 ? 0 : 3] ?? [0, 0, 0]),
        120,
      ),
    );
    const gif = encodeGif(frames);
    expect(new TextDecoder().decode(gif.subarray(0, 6))).toBe('GIF89a');
    const d = decode(gif);
    expect([d.width, d.height, d.frames.length]).toEqual([40, 30, 3]);
    expect(d.delays).toEqual([120, 120, 120]);
    for (let f = 0; f < 3; f++)
      for (let y = 0; y < 30; y++)
        for (let x = 0; x < 40; x++) {
          const i = (y * 40 + x) * 4;
          expect(rgbAt(d, f, x, y)).toEqual([...(frames[f]?.rgba.subarray(i, i + 3) ?? [])]);
        }
  });

  it('reduces many colours to a close palette, past the LZW table reset', () => {
    const frames = [frame(160, 120, (x, y) => [x, (y * 2) & 255, (x * y) & 255])];
    const d = decode(encodeGif(frames));
    let error = 0;
    for (let y = 0; y < 120; y++)
      for (let x = 0; x < 160; x++) {
        const [r = 0, g = 0, b = 0] = rgbAt(d, 0, x, y);
        error += Math.abs(r - x) + Math.abs(g - ((y * 2) & 255)) + Math.abs(b - ((x * y) & 255));
      }
    expect(error / (160 * 120 * 3)).toBeLessThan(12);
  });

  it('refuses frames of different sizes', () => {
    expect(() => encodeGif([frame(4, 4, () => [0, 0, 0]), frame(5, 4, () => [0, 0, 0])])).toThrow(/4x4/);
    expect(() => encodeGif([])).toThrow(/at least one frame/);
  });
});
