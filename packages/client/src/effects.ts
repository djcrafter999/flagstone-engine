/**
 * The effect-layer hook: client modules describe effects as
 * plain draw lists, and a renderer draws them. `renderer-pixi` draws them
 * in the browser; `rasterizeEffects` draws the same lists into an RGBA
 * buffer (golden images, `flagstone map render --effects`). Nothing here
 * touches the DOM.
 */

/** How an item combines with what is under it. */
export type EffectBlend = 'normal' | 'add' | 'multiply';

/** A colour as 0xRRGGBB. */
export type EffectColor = number;

interface ItemBase {
  /** 0..1 (default 1). */
  readonly alpha?: number;
  readonly blend?: EffectBlend;
  /** World items: the floor they belong to (default the player's); hidden with that floor. */
  readonly floor?: number;
}

/**
 * Units: in the `world` slot positions and sizes are in tiles (x = 3 is
 * the left edge of column 3, 3.5 its centre); in the `screen` slot they
 * are CSS pixels of the view.
 */
export interface EffectRect extends ItemBase {
  readonly kind: 'rect';
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly color: EffectColor;
}

/** A filled circle; `soft` fades it from the centre out (a glow). */
export interface EffectCircle extends ItemBase {
  readonly kind: 'circle';
  readonly x: number;
  readonly y: number;
  readonly r: number;
  readonly color: EffectColor;
  readonly soft?: boolean;
}

/** A straight line between two points, in the slot's units. */
export interface EffectLine extends ItemBase {
  readonly kind: 'line';
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
  readonly color: EffectColor;
  /** In the slot's units. */
  readonly width: number;
}

/** A frame of a sprite sheet, centred on (x, y), multiplied by `tint`. */
export interface EffectSprite extends ItemBase {
  readonly kind: 'sprite';
  readonly sprite: string;
  readonly frame: number;
  readonly x: number;
  readonly y: number;
  /** Size multiplier (default 1: the frame's own pixels in the world, at the view's zoom on screen). */
  readonly scale?: number;
  readonly tint?: EffectColor;
}

/** One shape or sprite an effect layer draws. */
export type EffectItem = EffectRect | EffectCircle | EffectLine | EffectSprite;

/** A light: brightens the darkness overlay around a point, in tiles. */
export interface EffectLight {
  readonly x: number;
  readonly y: number;
  readonly floor: number;
  /** Tiles from the centre to where the light ends. */
  readonly radius: number;
  readonly color: EffectColor;
  /** 0..1 (more saturates). */
  readonly intensity: number;
}

/** What a `light` layer gives: an ambient colour (white: no darkening) and lights. */
export interface LightOutput {
  readonly ambient?: EffectColor;
  readonly lights?: readonly EffectLight[];
}

/** What a layer's `draw` learns about the frame. */
export interface EffectFrame {
  /** The page clock (ms), for animation. */
  readonly nowMs: number;
  /** Server time in ms (the server tick times the tick length, interpolated); the same on every client. */
  readonly serverMs: number;
  readonly tileSize: number;
  /** World pixels to CSS pixels. */
  readonly zoom: number;
  /** The world pixel at the view's top-left corner (unzoomed). */
  readonly originX: number;
  readonly originY: number;
  /** View size in CSS pixels. */
  readonly width: number;
  readonly height: number;
  /** Tiles in view (x0 <= x < x1). */
  readonly bounds: { readonly x0: number; readonly y0: number; readonly x1: number; readonly y1: number };
  readonly mapId: string;
  /** The player's floor, and the highest floor drawn. */
  readonly floor: number;
  readonly highestFloor: number;
  /** A tile above the player hides the upper floors (indoors, under a roof). */
  readonly underRoof: boolean;
  /** The combined ambient of the `light` layers (0xffffff without darkness); set before other slots draw. */
  readonly ambient: EffectColor;
}

/**
 * `world`: over a floor's tiles and sprites, in tiles. `light`: the
 * darkness overlay, multiplied over the world. `screen`: over everything,
 * in CSS pixels (rain, fog). Layers of a slot draw in `order`, then in the
 * order they were added.
 */
export type EffectLayerDef =
  | {
      readonly id: string;
      readonly slot: 'world' | 'screen';
      readonly order?: number;
      draw(frame: EffectFrame): readonly EffectItem[];
    }
  | {
      readonly id: string;
      readonly slot: 'light';
      readonly order?: number;
      draw(frame: EffectFrame): LightOutput;
    };

/** One frame's effects for a renderer. */
export interface ComputedEffects {
  /** World items without a `floor` belong to this one (the player's). */
  readonly floor: number;
  readonly world: readonly EffectItem[];
  /** Null when no light layer gave an ambient or lights. */
  readonly light: { readonly ambient: EffectColor; readonly lights: readonly EffectLight[] } | null;
  readonly screen: readonly EffectItem[];
}

/** A frame without effects. */
export const NO_EFFECTS: ComputedEffects = { floor: 0, world: [], light: null, screen: [] };

/** Multiplies two colours channel by channel. */
export function multiplyColor(a: EffectColor, b: EffectColor): EffectColor {
  const ch = (shift: number): number => Math.round((((a >> shift) & 255) * ((b >> shift) & 255)) / 255);
  return (ch(16) << 16) | (ch(8) << 8) | ch(0);
}

/** Mixes two colours: `t` = 0 gives `a`, 1 gives `b`. */
export function mixColor(a: EffectColor, b: EffectColor, t: number): EffectColor {
  const k = Math.min(1, Math.max(0, t));
  const ch = (shift: number): number => Math.round(((a >> shift) & 255) * (1 - k) + ((b >> shift) & 255) * k);
  return (ch(16) << 16) | (ch(8) << 8) | ch(0);
}

/** `#rrggbb` or `#rgb` to a colour; undefined if it is not one. */
export function parseColor(text: string): EffectColor | undefined {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(text.trim());
  if (m === null) return undefined;
  const hex = m[1] ?? '';
  const full = hex.length === 3 ? [...hex].map((c) => c + c).join('') : hex;
  return Number.parseInt(full, 16);
}

/** How much a light (or soft circle) gives at `t` = distance / radius: 1 at the centre, 0 from the edge on. */
export function falloff(t: number): number {
  if (t >= 1) return 0;
  const u = 1 - t * t;
  return u * u;
}

/** Runs the layers for a frame: light layers first (their ambient goes into the frame), then world and screen. */
export function collectEffects(layers: readonly EffectLayerDef[], base: Omit<EffectFrame, 'ambient'>): ComputedEffects {
  if (layers.length === 0) return NO_EFFECTS;
  const sorted = layers
    .map((layer, i) => ({ layer, i }))
    .sort((a, b) => (a.layer.order ?? 0) - (b.layer.order ?? 0) || a.i - b.i)
    .map((e) => e.layer);
  let ambient: EffectColor = 0xffffff;
  let anyLight = false;
  const lights: EffectLight[] = [];
  const frame0: EffectFrame = { ...base, ambient };
  for (const layer of sorted) {
    if (layer.slot !== 'light') continue;
    const out = layer.draw(frame0);
    if (out.ambient !== undefined) {
      ambient = multiplyColor(ambient, out.ambient);
      anyLight = true;
    }
    for (const l of out.lights ?? []) if (l.floor <= base.highestFloor) lights.push(l);
  }
  // Lights only matter where something is dark.
  const light = anyLight && ambient !== 0xffffff ? { ambient, lights } : null;
  const frame: EffectFrame = { ...base, ambient };
  const world: EffectItem[] = [];
  const screen: EffectItem[] = [];
  for (const layer of sorted) {
    if (layer.slot === 'light') continue;
    const items = layer.draw(frame);
    if (layer.slot === 'world') {
      for (const item of items) if ((item.floor ?? base.floor) <= base.highestFloor) world.push(item);
    } else for (const item of items) screen.push(item);
  }
  return { floor: base.floor, world, light, screen };
}

/** The view transform a renderer uses, so the effect frame and the drawing agree. */
export interface ViewTransform {
  readonly zoom: number;
  readonly originX: number;
  readonly originY: number;
  readonly width: number;
  readonly height: number;
}

/** Tiles in view for a transform, one tile of margin around. */
export function viewBounds(t: ViewTransform, tileSize: number): EffectFrame['bounds'] {
  return {
    x0: Math.floor(t.originX / tileSize) - 1,
    y0: Math.floor(t.originY / tileSize) - 1,
    x1: Math.ceil((t.originX + t.width / t.zoom) / tileSize) + 1,
    y1: Math.ceil((t.originY + t.height / t.zoom) / tileSize) + 1,
  };
}

/** A small deterministic hash of integers to 0..1 (particles, flicker): no `Math.random`, same on every client. */
export function hash01(a: number, b = 0, c = 0): number {
  let h = Math.imul(a | 0, 0x27d4eb2d) ^ Math.imul(b | 0, 0x165667b1) ^ Math.imul(c | 0, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** A string to an integer seed (an entity or emitter key). */
export function seedOf(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h | 0;
}
