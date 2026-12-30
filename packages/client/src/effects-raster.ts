import { type ComputedEffects, type EffectBlend, type EffectItem, falloff, type ViewTransform } from './effects.ts';

/** An RGBA image in memory (pngjs's `PNG` fits). */
export interface RgbaImage {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array;
}

/** A sprite frame for `sprite` items: its pixels and size. */
export interface RasterFrame {
  readonly image: RgbaImage;
  readonly sx: number;
  readonly sy: number;
  readonly width: number;
  readonly height: number;
}

/** How `rasterizeEffects` draws a frame. */
export interface RasterOptions {
  readonly view: ViewTransform;
  readonly tileSize: number;
  /** Looks up a sprite frame for `sprite` items (missing: the item is skipped). */
  readonly frame?: (sprite: string, frame: number) => RasterFrame | undefined;
}

/**
 * Draws one frame's effects into `image` in place, as `renderer-pixi`
 * does: world items, then the darkness overlay (multiplied), then screen
 * items. `image` holds the world as drawn with `view`.
 */
export function rasterizeEffects(image: RgbaImage, effects: ComputedEffects, options: RasterOptions): void {
  const { view, tileSize } = options;
  const world = (x: number): number => x * tileSize * view.zoom;
  const toScreenX = (x: number): number => (x * tileSize - view.originX) * view.zoom;
  const toScreenY = (y: number): number => (y * tileSize - view.originY) * view.zoom;
  for (const item of effects.world)
    drawItem(image, item, { x: toScreenX, y: toScreenY, size: world, spriteScale: view.zoom }, options);
  if (effects.light !== null) drawLight(image, effects.light, tileSize, view);
  const id = (v: number): number => v;
  for (const item of effects.screen) drawItem(image, item, { x: id, y: id, size: id, spriteScale: view.zoom }, options);
}

interface Mapping {
  readonly x: (v: number) => number;
  readonly y: (v: number) => number;
  /** A length in the slot's units to pixels. */
  readonly size: (v: number) => number;
  readonly spriteScale: number;
}

function blendPixel(img: RgbaImage, px: number, py: number, color: number, alpha: number, blend: EffectBlend): void {
  if (px < 0 || py < 0 || px >= img.width || py >= img.height || alpha <= 0) return;
  const i = (py * img.width + px) * 4;
  const d = img.data;
  const a = Math.min(1, alpha);
  const sr = (color >> 16) & 255;
  const sg = (color >> 8) & 255;
  const sb = color & 255;
  const mix = (dst: number, src: number): number => {
    if (blend === 'add') return Math.min(255, dst + src * a);
    if (blend === 'multiply') return dst * (1 - a + (src / 255) * a);
    return dst * (1 - a) + src * a;
  };
  d[i] = Math.round(mix(d[i] ?? 0, sr));
  d[i + 1] = Math.round(mix(d[i + 1] ?? 0, sg));
  d[i + 2] = Math.round(mix(d[i + 2] ?? 0, sb));
  if (blend === 'normal') d[i + 3] = Math.round((d[i + 3] ?? 0) * (1 - a) + 255 * a);
}

function drawItem(img: RgbaImage, item: EffectItem, m: Mapping, options: RasterOptions): void {
  const alpha = item.alpha ?? 1;
  const blend = item.blend ?? 'normal';
  if (alpha <= 0) return;
  switch (item.kind) {
    case 'rect': {
      const x0 = Math.round(m.x(item.x));
      const y0 = Math.round(m.y(item.y));
      const x1 = Math.round(m.x(item.x + item.w));
      const y1 = Math.round(m.y(item.y + item.h));
      for (let y = Math.max(0, y0); y < Math.min(img.height, y1); y++)
        for (let x = Math.max(0, x0); x < Math.min(img.width, x1); x++) blendPixel(img, x, y, item.color, alpha, blend);
      return;
    }
    case 'circle': {
      const cx = m.x(item.x);
      const cy = m.y(item.y);
      const r = m.size(item.r);
      if (r <= 0) return;
      for (let y = Math.max(0, Math.floor(cy - r)); y <= Math.min(img.height - 1, Math.ceil(cy + r)); y++)
        for (let x = Math.max(0, Math.floor(cx - r)); x <= Math.min(img.width - 1, Math.ceil(cx + r)); x++) {
          const t = Math.hypot(x + 0.5 - cx, y + 0.5 - cy) / r;
          if (t >= 1) continue;
          blendPixel(img, x, y, item.color, item.soft === true ? alpha * falloff(t) : alpha, blend);
        }
      return;
    }
    case 'line': {
      const x1 = m.x(item.x1);
      const y1 = m.y(item.y1);
      const x2 = m.x(item.x2);
      const y2 = m.y(item.y2);
      const half = Math.max(0.5, m.size(item.width) / 2);
      const len = Math.hypot(x2 - x1, y2 - y1);
      const minX = Math.max(0, Math.floor(Math.min(x1, x2) - half));
      const maxX = Math.min(img.width - 1, Math.ceil(Math.max(x1, x2) + half));
      const minY = Math.max(0, Math.floor(Math.min(y1, y2) - half));
      const maxY = Math.min(img.height - 1, Math.ceil(Math.max(y1, y2) + half));
      for (let y = minY; y <= maxY; y++)
        for (let x = minX; x <= maxX; x++) {
          const px = x + 0.5;
          const py = y + 0.5;
          const t =
            len === 0 ? 0 : Math.max(0, Math.min(1, ((px - x1) * (x2 - x1) + (py - y1) * (y2 - y1)) / (len * len)));
          const d = Math.hypot(px - (x1 + t * (x2 - x1)), py - (y1 + t * (y2 - y1)));
          if (d <= half) blendPixel(img, x, y, item.color, alpha, blend);
        }
      return;
    }
    case 'sprite': {
      const f = options.frame?.(item.sprite, item.frame);
      if (f === undefined) return;
      const scale = (item.scale ?? 1) * m.spriteScale;
      const w = f.width * scale;
      const h = f.height * scale;
      const left = m.x(item.x) - w / 2;
      const top = m.y(item.y) - h / 2;
      const tint = item.tint ?? 0xffffff;
      for (let y = Math.max(0, Math.floor(top)); y < Math.min(img.height, Math.ceil(top + h)); y++)
        for (let x = Math.max(0, Math.floor(left)); x < Math.min(img.width, Math.ceil(left + w)); x++) {
          const sx = f.sx + Math.min(f.width - 1, Math.floor((x + 0.5 - left) / scale));
          const sy = f.sy + Math.min(f.height - 1, Math.floor((y + 0.5 - top) / scale));
          const si = (sy * f.image.width + sx) * 4;
          const sa = (f.image.data[si + 3] ?? 0) / 255;
          if (sa === 0) continue;
          const ch = (o: number, shift: number): number =>
            Math.round(((f.image.data[si + o] ?? 0) * ((tint >> shift) & 255)) / 255);
          blendPixel(img, x, y, (ch(0, 16) << 16) | (ch(1, 8) << 8) | ch(2, 0), alpha * sa, blend);
        }
      return;
    }
  }
}

/** The darkness overlay: ambient plus each light's falloff, clamped, multiplied over the image. */
function drawLight(
  img: RgbaImage,
  light: NonNullable<ComputedEffects['light']>,
  tileSize: number,
  view: ViewTransform,
): void {
  const n = img.width * img.height;
  const map = new Float32Array(n * 3);
  const ar = ((light.ambient >> 16) & 255) / 255;
  const ag = ((light.ambient >> 8) & 255) / 255;
  const ab = (light.ambient & 255) / 255;
  for (let i = 0; i < n; i++) {
    map[i * 3] = ar;
    map[i * 3 + 1] = ag;
    map[i * 3 + 2] = ab;
  }
  for (const l of light.lights) {
    const cx = (l.x * tileSize - view.originX) * view.zoom;
    const cy = (l.y * tileSize - view.originY) * view.zoom;
    const r = l.radius * tileSize * view.zoom;
    if (r <= 0) continue;
    const lr = (((l.color >> 16) & 255) / 255) * l.intensity;
    const lg = (((l.color >> 8) & 255) / 255) * l.intensity;
    const lb = ((l.color & 255) / 255) * l.intensity;
    for (let y = Math.max(0, Math.floor(cy - r)); y <= Math.min(img.height - 1, Math.ceil(cy + r)); y++)
      for (let x = Math.max(0, Math.floor(cx - r)); x <= Math.min(img.width - 1, Math.ceil(cx + r)); x++) {
        const f = falloff(Math.hypot(x + 0.5 - cx, y + 0.5 - cy) / r);
        if (f <= 0) continue;
        const i = (y * img.width + x) * 3;
        map[i] = (map[i] ?? 0) + lr * f;
        map[i + 1] = (map[i + 1] ?? 0) + lg * f;
        map[i + 2] = (map[i + 2] ?? 0) + lb * f;
      }
  }
  const d = img.data;
  for (let i = 0; i < n; i++)
    for (let c = 0; c < 3; c++) d[i * 4 + c] = Math.round((d[i * 4 + c] ?? 0) * Math.min(1, map[i * 3 + c] ?? 0));
}
