/**
 * A small animated GIF encoder for `flagstone capture` (decision 0073): one
 * palette for the whole clip (median cut over 15-bit colours), frames after
 * the first store only the rectangle that changed, with unchanged pixels
 * transparent, and LZW as in the GIF89a specification. No dithering: the
 * game's pixel art keeps hard edges.
 */

/** One frame: RGBA pixels (alpha ignored), and how long it shows. */
export interface GifFrame {
  readonly width: number;
  readonly height: number;
  readonly rgba: Uint8Array;
  readonly delayMs: number;
}

/** The palette index left free for "unchanged since the last frame". */
const TRANSPARENT = 255;

const key15 = (r: number, g: number, b: number): number => ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);

interface Bin {
  readonly key: number;
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly count: number;
}

/** Median cut over the colour histogram: at most `size` colours, and each 15-bit key's palette index. */
export function buildPalette(
  frames: readonly GifFrame[],
  size = 255,
): { palette: Uint8Array; indexOf: Uint8Array; colours: number } {
  const count = new Uint32Array(32768);
  const sum = new Float64Array(32768 * 3);
  for (const f of frames) {
    const px = f.rgba;
    // Every pixel of the first frame; a sample of later ones (they mostly repeat it).
    const stride = f === frames[0] ? 4 : 12;
    for (let i = 0; i < px.length; i += stride) {
      const r = px[i] ?? 0;
      const g = px[i + 1] ?? 0;
      const b = px[i + 2] ?? 0;
      const k = key15(r, g, b);
      count[k] = (count[k] ?? 0) + 1;
      sum[k * 3] = (sum[k * 3] ?? 0) + r;
      sum[k * 3 + 1] = (sum[k * 3 + 1] ?? 0) + g;
      sum[k * 3 + 2] = (sum[k * 3 + 2] ?? 0) + b;
    }
  }
  const bins: Bin[] = [];
  for (let k = 0; k < 32768; k++) {
    const n = count[k] ?? 0;
    if (n > 0)
      bins.push({
        key: k,
        r: (sum[k * 3] ?? 0) / n,
        g: (sum[k * 3 + 1] ?? 0) / n,
        b: (sum[k * 3 + 2] ?? 0) / n,
        count: n,
      });
  }
  type Channel = 'r' | 'g' | 'b';
  const range = (box: readonly Bin[], c: Channel): number => {
    let lo = 255;
    let hi = 0;
    for (const bin of box) {
      lo = Math.min(lo, bin[c]);
      hi = Math.max(hi, bin[c]);
    }
    return hi - lo;
  };
  let boxes: Bin[][] = bins.length === 0 ? [] : [bins];
  while (boxes.length < size) {
    // Split the box with the widest channel range, weighted by how many pixels it holds.
    let best = -1;
    let bestScore = 0;
    for (let i = 0; i < boxes.length; i++) {
      const box = boxes[i] ?? [];
      if (box.length < 2) continue;
      const pixels = box.reduce((n, bin) => n + bin.count, 0);
      const score = Math.max(range(box, 'r'), range(box, 'g'), range(box, 'b')) * Math.sqrt(pixels);
      if (score > bestScore) {
        bestScore = score;
        best = i;
      }
    }
    if (best < 0) break;
    const box = boxes[best] ?? [];
    const channel: Channel = (['r', 'g', 'b'] as const).reduce((a, c) => (range(box, c) > range(box, a) ? c : a), 'r');
    const sorted = [...box].sort((a, b) => a[channel] - b[channel]);
    const half = sorted.reduce((n, bin) => n + bin.count, 0) / 2;
    let seen = 0;
    let cut = 1;
    for (let i = 0; i < sorted.length - 1; i++) {
      seen += sorted[i]?.count ?? 0;
      cut = i + 1;
      if (seen >= half) break;
    }
    boxes = [...boxes.slice(0, best), sorted.slice(0, cut), sorted.slice(cut), ...boxes.slice(best + 1)];
  }
  const palette = new Uint8Array(256 * 3);
  const indexOf = new Uint8Array(32768);
  boxes.forEach((box, i) => {
    const n = box.reduce((t, bin) => t + bin.count, 0);
    palette[i * 3] = Math.round(box.reduce((t, bin) => t + bin.r * bin.count, 0) / n);
    palette[i * 3 + 1] = Math.round(box.reduce((t, bin) => t + bin.g * bin.count, 0) / n);
    palette[i * 3 + 2] = Math.round(box.reduce((t, bin) => t + bin.b * bin.count, 0) / n);
    for (const bin of box) indexOf[bin.key] = i;
  });
  // Keys never seen (sampled frames): the nearest palette colour.
  for (let k = 0; k < 32768; k++) {
    if ((count[k] ?? 0) > 0 || boxes.length === 0) continue;
    const r = ((k >> 10) << 3) + 4;
    const g = (((k >> 5) & 31) << 3) + 4;
    const b = ((k & 31) << 3) + 4;
    let best = 0;
    let bestD = Number.POSITIVE_INFINITY;
    for (let i = 0; i < boxes.length; i++) {
      const d =
        ((palette[i * 3] ?? 0) - r) ** 2 + ((palette[i * 3 + 1] ?? 0) - g) ** 2 + ((palette[i * 3 + 2] ?? 0) - b) ** 2;
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    indexOf[k] = best;
  }
  return { palette, indexOf, colours: boxes.length };
}

/** Bytes, growing as needed. */
class Bytes {
  private buf = new Uint8Array(1 << 16);
  length = 0;
  push(...values: number[]): void {
    for (const v of values) this.byte(v);
  }
  byte(v: number): void {
    if (this.length === this.buf.length) {
      const next = new Uint8Array(this.buf.length * 2);
      next.set(this.buf);
      this.buf = next;
    }
    this.buf[this.length++] = v & 0xff;
  }
  u16(v: number): void {
    this.byte(v);
    this.byte(v >> 8);
  }
  bytes(): Uint8Array {
    return this.buf.slice(0, this.length);
  }
}

/** The LZW-compressed image data, in sub-blocks (GIF89a, section 22 and appendix F). */
function lzw(out: Bytes, indices: Uint8Array, minCodeSize: number): void {
  out.byte(minCodeSize);
  const clear = 1 << minCodeSize;
  const end = clear + 1;
  let codeSize = minCodeSize + 1;
  let next = end + 1;
  // Codes for (prefix code, next index), valid while their generation is the current one.
  const table = new Map<number, number>();
  let block: number[] = [];
  let acc = 0;
  let bits = 0;
  const emit = (code: number): void => {
    acc |= code << bits;
    bits += codeSize;
    while (bits >= 8) {
      block.push(acc & 0xff);
      acc >>>= 8;
      bits -= 8;
      if (block.length === 255) {
        out.byte(255);
        out.push(...block);
        block = [];
      }
    }
  };
  emit(clear);
  let prefix = indices[0] ?? 0;
  for (let i = 1; i < indices.length; i++) {
    const c = indices[i] ?? 0;
    const k = (prefix << 8) | c;
    const found = table.get(k);
    if (found !== undefined) {
      prefix = found;
      continue;
    }
    emit(prefix);
    if (next === 4096) {
      emit(clear);
      table.clear();
      codeSize = minCodeSize + 1;
      next = end + 1;
    } else {
      if (next >= 1 << codeSize) codeSize++;
      table.set(k, next++);
    }
    prefix = c;
  }
  emit(prefix);
  emit(end);
  if (bits > 0) block.push(acc & 0xff);
  for (let i = 0; i < block.length; i += 255) {
    const part = block.slice(i, i + 255);
    out.byte(part.length);
    out.push(...part);
  }
  out.byte(0);
}

/** Encodes frames of one size as a looping animated GIF. */
export function encodeGif(frames: readonly GifFrame[]): Uint8Array {
  const first = frames[0];
  if (first === undefined) throw new Error('A GIF needs at least one frame.');
  const { width, height } = first;
  for (const f of frames)
    if (f.width !== width || f.height !== height || f.rgba.length !== width * height * 4)
      throw new Error(`Every frame must be ${width}x${height}.`);
  const { palette, indexOf } = buildPalette(frames);
  const out = new Bytes();
  for (const ch of 'GIF89a') out.byte(ch.charCodeAt(0));
  out.u16(width);
  out.u16(height);
  out.push(0xf7, 0, 0); // global colour table of 256, 8 bits per channel
  for (let i = 0; i < 256 * 3; i++) out.byte(palette[i] ?? 0);
  // Loop forever (the NETSCAPE2.0 application extension).
  out.push(0x21, 0xff, 11);
  for (const ch of 'NETSCAPE2.0') out.byte(ch.charCodeAt(0));
  out.push(3, 1, 0, 0, 0);

  let shown: Uint8Array | undefined;
  for (const f of frames) {
    const current = new Uint8Array(width * height);
    for (let p = 0, i = 0; p < current.length; p++, i += 4)
      current[p] = indexOf[key15(f.rgba[i] ?? 0, f.rgba[i + 1] ?? 0, f.rgba[i + 2] ?? 0)] ?? 0;
    // The rectangle that changed since the frame shown before (all of it for the first).
    let x0 = 0;
    let y0 = 0;
    let x1 = width - 1;
    let y1 = height - 1;
    if (shown !== undefined) {
      x0 = width;
      y0 = height;
      x1 = -1;
      y1 = -1;
      for (let y = 0; y < height; y++)
        for (let x = 0; x < width; x++)
          if (current[y * width + x] !== shown[y * width + x]) {
            x0 = Math.min(x0, x);
            x1 = Math.max(x1, x);
            y0 = Math.min(y0, y);
            y1 = Math.max(y1, y);
          }
      if (x1 < 0) {
        // Nothing changed: a 1x1 transparent frame keeps the timing.
        x0 = 0;
        y0 = 0;
        x1 = 0;
        y1 = 0;
      }
    }
    const w = x1 - x0 + 1;
    const h = y1 - y0 + 1;
    const indices = new Uint8Array(w * h);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const p = (y0 + y) * width + x0 + x;
        indices[y * w + x] = shown !== undefined && current[p] === shown[p] ? TRANSPARENT : (current[p] ?? 0);
      }
    // Graphic control: keep the previous frame (disposal 1), index 255 transparent, delay in 1/100 s.
    out.push(0x21, 0xf9, 4, (1 << 2) | (shown === undefined ? 0 : 1));
    out.u16(Math.max(2, Math.round(f.delayMs / 10)));
    out.push(TRANSPARENT, 0);
    out.byte(0x2c);
    out.u16(x0);
    out.u16(y0);
    out.u16(w);
    out.u16(h);
    out.byte(0);
    lzw(out, indices, 8);
    shown = current;
  }
  out.byte(0x3b);
  return out.bytes();
}
