import { GLYPH_HEIGHT, GLYPH_WIDTH, glyph } from './font.ts';

/** An RGBA colour, each channel 0-255. */
export type Rgba = readonly [number, number, number, number];

/** A minimal RGBA raster with the drawing operations the generator needs. */
export class RgbaImage {
  readonly width: number;
  readonly height: number;
  /** Row-major RGBA bytes, starting fully transparent. */
  readonly data: Uint8Array;

  constructor(width: number, height: number) {
    this.width = width;
    this.height = height;
    this.data = new Uint8Array(width * height * 4);
  }

  /** Sets one pixel; coordinates outside the image are ignored. */
  set(x: number, y: number, color: Rgba): void {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return;
    const i = (y * this.width + x) * 4;
    this.data[i] = color[0];
    this.data[i + 1] = color[1];
    this.data[i + 2] = color[2];
    this.data[i + 3] = color[3];
  }

  /** Fills an axis-aligned rectangle. */
  fillRect(x: number, y: number, w: number, h: number, color: Rgba): void {
    for (let yy = y; yy < y + h; yy += 1) {
      for (let xx = x; xx < x + w; xx += 1) this.set(xx, yy, color);
    }
  }

  /** Draws a one-pixel rectangle outline. */
  strokeRect(x: number, y: number, w: number, h: number, color: Rgba): void {
    this.fillRect(x, y, w, 1, color);
    this.fillRect(x, y + h - 1, w, 1, color);
    this.fillRect(x, y, 1, h, color);
    this.fillRect(x + w - 1, y, 1, h, color);
  }

  /** Draws text with the built-in 3x5 font, each font pixel `scale` image pixels wide. */
  drawText(text: string, x: number, y: number, color: Rgba, scale: number): void {
    let cursor = x;
    for (const char of text) {
      const rows = glyph(char);
      if (rows !== undefined) {
        for (let gy = 0; gy < GLYPH_HEIGHT; gy += 1) {
          for (let gx = 0; gx < GLYPH_WIDTH; gx += 1) {
            if (rows[gy]?.[gx] === '#') this.fillRect(cursor + gx * scale, y + gy * scale, scale, scale, color);
          }
        }
      }
      cursor += (GLYPH_WIDTH + 1) * scale;
    }
  }
}

/** Darkens (negative amount) or lightens (positive) an opaque colour. */
export function shade(color: Rgba, amount: number): Rgba {
  const f = (c: number) => Math.max(0, Math.min(255, Math.round(c + amount)));
  return [f(color[0]), f(color[1]), f(color[2]), color[3]];
}

/** Black or white, whichever reads better on the given background. */
export function inkFor(background: Rgba): Rgba {
  const luminance = 0.299 * background[0] + 0.587 * background[1] + 0.114 * background[2];
  return luminance > 140 ? [0, 0, 0, 255] : [255, 255, 255, 255];
}
