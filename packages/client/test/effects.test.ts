import { describe, expect, it } from 'vitest';
import {
  collectEffects,
  type EffectFrame,
  type EffectLayerDef,
  falloff,
  hash01,
  mixColor,
  multiplyColor,
  parseColor,
  rasterizeEffects,
  viewBounds,
} from '../src/index.ts';

const base: Omit<EffectFrame, 'ambient'> = {
  nowMs: 0,
  serverMs: 0,
  tileSize: 16,
  zoom: 1,
  originX: 0,
  originY: 0,
  width: 64,
  height: 64,
  bounds: { x0: 0, y0: 0, x1: 4, y1: 4 },
  mapId: 'demo:town',
  floor: 0,
  highestFloor: 0,
  underRoof: false,
};

describe('colours', () => {
  it('parses, multiplies and mixes', () => {
    expect(parseColor('#ff8000')).toBe(0xff8000);
    expect(parseColor('#f80')).toBe(0xff8800);
    expect(parseColor('red')).toBeUndefined();
    expect(multiplyColor(0xff8000, 0x808080)).toBe(0x804000);
    expect(mixColor(0x000000, 0xffffff, 0.5)).toBe(0x808080);
  });

  it('falls off from 1 to 0', () => {
    expect(falloff(0)).toBe(1);
    expect(falloff(1)).toBe(0);
    expect(falloff(0.5)).toBeCloseTo(0.5625);
  });

  it('hashes deterministically', () => {
    expect(hash01(1, 2, 3)).toBe(hash01(1, 2, 3));
    expect(hash01(1, 2, 3)).not.toBe(hash01(1, 2, 4));
    expect(hash01(7)).toBeGreaterThanOrEqual(0);
    expect(hash01(7)).toBeLessThan(1);
  });
});

describe('collectEffects', () => {
  it('runs light layers first, multiplies ambients and passes the result on', () => {
    let seen = 0;
    const layers: EffectLayerDef[] = [
      {
        id: 'rain',
        slot: 'screen',
        draw: (f) => {
          seen = f.ambient;
          return [{ kind: 'rect', x: 0, y: 0, w: 1, h: 1, color: 0xffffff }];
        },
      },
      { id: 'day', slot: 'light', draw: () => ({ ambient: 0x808080, lights: [] }) },
      {
        id: 'clouds',
        slot: 'light',
        draw: () => ({
          ambient: 0x808080,
          lights: [{ x: 1, y: 1, floor: 0, radius: 2, color: 0xffffff, intensity: 1 }],
        }),
      },
      {
        id: 'sparks',
        slot: 'world',
        draw: () => [
          { kind: 'circle', x: 1, y: 1, r: 0.2, color: 0xff0000 },
          { kind: 'circle', x: 1, y: 1, r: 0.2, color: 0xff0000, floor: 1 },
        ],
      },
    ];
    const fx = collectEffects(layers, base);
    expect(fx.light?.ambient).toBe(0x404040);
    expect(fx.light?.lights).toHaveLength(1);
    expect(seen).toBe(0x404040);
    // The item on floor 1 is above the highest floor drawn.
    expect(fx.world).toHaveLength(1);
    expect(fx.screen).toHaveLength(1);
  });

  it('gives no overlay when nothing is dark', () => {
    const fx = collectEffects([{ id: 'l', slot: 'light', draw: () => ({ ambient: 0xffffff }) }], base);
    expect(fx.light).toBeNull();
  });

  it('computes the tiles in view', () => {
    expect(viewBounds({ zoom: 2, originX: 32, originY: 0, width: 64, height: 32 }, 16)).toEqual({
      x0: 1,
      y0: -1,
      x1: 5,
      y1: 2,
    });
  });
});

describe('rasterizeEffects', () => {
  const image = () => ({ width: 64, height: 64, data: new Uint8Array(64 * 64 * 4).fill(200) });
  const at = (img: { data: Uint8Array; width: number }, x: number, y: number) => [
    ...img.data.slice((y * img.width + x) * 4, (y * img.width + x) * 4 + 4),
  ];
  const view = { zoom: 1, originX: 0, originY: 0, width: 64, height: 64 };

  it('darkens by the ambient and brightens around a light', () => {
    const img = image();
    rasterizeEffects(
      img,
      {
        floor: 0,
        world: [],
        light: { ambient: 0x000000, lights: [{ x: 1, y: 1, floor: 0, radius: 1, color: 0xffffff, intensity: 1 }] },
        screen: [],
      },
      { view, tileSize: 16 },
    );
    expect(at(img, 40, 40)).toEqual([0, 0, 0, 200]);
    expect(at(img, 16, 16)[0]).toBeGreaterThan(190);
  });

  it('draws world items in tiles and screen items in pixels', () => {
    const img = image();
    rasterizeEffects(
      img,
      {
        floor: 0,
        world: [{ kind: 'rect', x: 1, y: 1, w: 1, h: 1, color: 0xff0000 }],
        light: null,
        screen: [{ kind: 'rect', x: 0, y: 0, w: 2, h: 2, color: 0x0000ff, blend: 'add' }],
      },
      { view, tileSize: 16 },
    );
    expect(at(img, 20, 20)).toEqual([255, 0, 0, 255]);
    expect(at(img, 1, 1)).toEqual([200, 200, 255, 200]);
    expect(at(img, 40, 1)).toEqual([200, 200, 200, 200]);
  });
});
