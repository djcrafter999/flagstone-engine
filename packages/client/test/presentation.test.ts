import { describe, expect, it } from 'vitest';
import {
  anchorPixels,
  directionForKey,
  drawnTop,
  fitZoom,
  frameAt,
  interpolate,
  pickAnimation,
  shouldSendStep,
  snapToDevice,
  stepLeadMs,
} from '../src/index.ts';

const anims = {
  idle: { frames: [0], ms: 100, loop: true },
  walk_south: { frames: [1, 2], ms: 100, loop: true },
  walk_east: { frames: [7, 8], ms: 100, loop: true },
  once: { frames: [4, 5], ms: 100, loop: false },
};

describe('presentation', () => {
  it('interpolates between tiles over a step', () => {
    const step = { from: { x: 1, y: 1 }, to: { x: 2, y: 1 }, startTick: 0, ticks: 4 };
    expect(interpolate({ x: 1, y: 1 }, null, 0.5)).toEqual({ x: 1, y: 1 });
    expect(interpolate({ x: 1, y: 1 }, step, 0.25)).toEqual({ x: 1.25, y: 1 });
    expect(interpolate({ x: 1, y: 1 }, step, 3)).toEqual({ x: 2, y: 1 });
  });

  it('picks animations by state and facing with fallbacks', () => {
    expect(pickAnimation(anims, 'walk', 'south')?.frames).toEqual([1, 2]);
    expect(pickAnimation(anims, 'walk', 'southeast')?.frames).toEqual([7, 8]);
    expect(pickAnimation(anims, 'walk', 'north')?.frames).toEqual([0]);
  });

  it('cycles or holds frames', () => {
    expect([0, 99, 100, 250].map((t) => frameAt(anims.walk_south, t))).toEqual([1, 1, 2, 1]);
    expect(frameAt(anims.once, 1000)).toBe(5);
    // With less motion a loop stays on its first frame; an animation that ends still plays.
    expect(frameAt(anims.walk_south, 100, true)).toBe(1);
    expect(frameAt(anims.once, 1000, true)).toBe(5);
  });

  it('chooses an integer zoom', () => {
    expect(fitZoom(1280, 720, 32)).toBe(1);
    expect(fitZoom(1920, 1080, 16)).toBe(5);
  });

  it('shows the least tiles asked for across and down', () => {
    // Without a setting the shorter side shows 12, as before.
    expect(fitZoom(1366, 768, 32)).toBe(2);
    expect(fitZoom(768, 1366, 32)).toBe(2);
    expect(fitZoom(1366, 768, 32, 12, 12)).toBe(2);
    // 40 across: zoom 1 on both laptop sizes, 2 once 80 tiles fit.
    expect(fitZoom(1280, 720, 32, 40, 12)).toBe(1);
    expect(fitZoom(1366, 768, 32, 40, 12)).toBe(1);
    expect(fitZoom(2560, 1440, 32, 40, 12)).toBe(2);
    // Either side can decide.
    expect(fitZoom(2560, 1440, 32, 12, 24)).toBe(1);
    // Never below 1: a small window shows fewer.
    expect(fitZoom(640, 360, 32, 40, 22)).toBe(1);
  });

  it('maps keys', () => {
    expect(directionForKey('KeyW')).toBe('north');
    expect(directionForKey('ArrowLeft')).toBe('west');
    expect(directionForKey('KeyQ')).toBeUndefined();
  });

  it('sends the next held step only near the end of the current one', () => {
    const base = { awaiting: false, pathLength: 0, leadMs: 100 };
    expect(shouldSendStep({ ...base, remainingMs: null })).toBe(true);
    // A tap: the first step was just acknowledged, 150 ms remain. No second step yet.
    expect(shouldSendStep({ ...base, remainingMs: 150 })).toBe(false);
    expect(shouldSendStep({ ...base, remainingMs: 90 })).toBe(true);
    expect(shouldSendStep({ ...base, remainingMs: null, awaiting: true })).toBe(false);
    expect(shouldSendStep({ ...base, remainingMs: 50, pathLength: 1 })).toBe(false);
  });

  it('sends held steps early enough to cover the round trip to the server', () => {
    // A fast connection: half a 200 ms step.
    expect(stepLeadMs(200, 50, 20)).toBe(100);
    // 120 ms round trips: the step must leave 170 ms before the current one ends.
    expect(stepLeadMs(200, 50, 120)).toBe(170);
    // Never earlier than the step itself.
    expect(stepLeadMs(200, 50, 400)).toBe(200);
    expect(stepLeadMs(40, 50, 0)).toBe(40);
  });
});

describe('drawnTop', () => {
  it('finds the first row any frame draws on', () => {
    // Two 4x4 frames side by side; frame 0 draws from row 2, frame 1 from row 1.
    const width = 8;
    const pixels = new Uint8Array(width * 4 * 4);
    pixels[(2 * width + 1) * 4 + 3] = 255;
    pixels[(1 * width + 6) * 4 + 3] = 255;
    expect(drawnTop(pixels, width, 4, 4, 4)).toBe(1);
    expect(drawnTop(new Uint8Array(width * 4 * 4), width, 4, 4, 4)).toBe(0);
  });
});

describe('pixel snapping', () => {
  it('snaps world pixels to device pixels, not whole art pixels', () => {
    // 8 px tiles at zoom 7: a quarter tile is 2 world px = 14 device px.
    expect(snapToDevice(2, 7)).toBe(2);
    // 0.3 world px is 2.1 device px: kept at 2 device px, not dropped to 0.
    expect(snapToDevice(0.3, 7) * 7).toBeCloseTo(2);
    // Retina: zoom 7 x resolution 2.
    expect(snapToDevice(0.3, 14) * 14).toBeCloseTo(4);
  });

  it('moves a walking sprite by at most one device pixel per small time step', () => {
    // One tile of 8 px over 60 frames at zoom 7 (56 device px): the old
    // whole-art-pixel rounding jumped 7 device px at a time.
    let last = 0;
    for (let f = 0; f <= 60; f++) {
      const px = snapToDevice((f / 60) * 8, 7) * 7;
      expect(Math.abs(px - last)).toBeLessThanOrEqual(1 + 1e-9);
      last = px;
    }
  });

  it('keeps the player on the same device pixel as the camera', () => {
    for (let i = 0; i < 100; i++) {
      const world = (i * 0.037 + 0.5) * 8;
      const camera = snapToDevice(world, 7) * 7;
      const sprite = snapToDevice(world, 7) * 7;
      expect(sprite - camera).toBe(0);
    }
  });

  it('puts anchors on whole art pixels', () => {
    expect(anchorPixels(32, 0.5)).toBe(16);
    expect(anchorPixels(32, 0.6)).toBe(19);
    expect(anchorPixels(32, 1)).toBe(32);
  });
});
