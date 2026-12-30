import { describe, expect, it } from 'vitest';
import { WalkKeys } from '../src/walk-keys.ts';

describe('walking keys', () => {
  it('walks the way of the newest key that is down', () => {
    const keys = new WalkKeys();
    keys.press('KeyD', 'east', false);
    keys.press('KeyW', 'north', false);
    expect(keys.wanted()).toBe('north');
    keys.release('KeyW');
    keys.dropTap();
    expect(keys.wanted()).toBe('east');
    keys.release('KeyD');
    expect(keys.wanted()).toBeNull();
  });

  it('goes on while a second key for the same way is down', () => {
    const keys = new WalkKeys();
    keys.press('KeyW', 'north', false);
    keys.press('ArrowUp', 'north', false);
    keys.dropTap();
    keys.release('KeyW');
    expect(keys.wanted()).toBe('north');
  });

  it('keeps a tap until it is used', () => {
    const keys = new WalkKeys();
    keys.press('KeyD', 'east', false);
    keys.release('KeyD');
    expect(keys.anyDown).toBe(false);
    expect(keys.wanted()).toBe('east');
    keys.dropTap();
    expect(keys.wanted()).toBeNull();
  });

  it('walks on with a held key after a hold, and forgets taps made before or during it', () => {
    const keys = new WalkKeys();
    keys.press('KeyA', 'west', false);
    keys.release('KeyA');
    const end = keys.hold();
    keys.press('KeyS', 'south', false);
    keys.release('KeyS');
    end();
    expect(keys.wanted()).toBeNull();

    const endSecond = keys.hold({ resume: 'walk' });
    keys.press('KeyD', 'east', false);
    expect(keys.wanted()).toBeNull();
    endSecond();
    expect(keys.wanted()).toBe('east');
  });

  it('waits for a new press after a press hold, whatever the key repeats', () => {
    const keys = new WalkKeys();
    keys.press('KeyD', 'east', false);
    const end = keys.hold({ resume: 'press' });
    keys.press('KeyD', 'east', true);
    end();
    keys.press('KeyD', 'east', true);
    expect(keys.wanted()).toBeNull();
    keys.press('KeyW', 'north', false);
    keys.dropTap();
    expect(keys.wanted()).toBe('north');
    keys.release('KeyW');
    keys.release('KeyD');
    keys.press('KeyD', 'east', false);
    expect(keys.wanted()).toBe('east');
  });

  it('holds until the last hold ends, and one press hold is enough to ask for a new press', () => {
    const keys = new WalkKeys();
    keys.press('KeyD', 'east', false);
    const first = keys.hold({ resume: 'press' });
    const second = keys.hold();
    first();
    first();
    expect(keys.held).toBe(true);
    second();
    expect(keys.held).toBe(false);
    expect(keys.wanted()).toBeNull();
  });

  it('counts a repeating key as down again when the page gets the keyboard back', () => {
    const keys = new WalkKeys();
    keys.press('KeyD', 'east', false);
    keys.clear();
    expect(keys.wanted()).toBeNull();
    keys.press('KeyD', 'east', true);
    expect(keys.wanted()).toBe('east');
  });
});
