import { describe, expect, it } from 'vitest';
import { buttonLabel } from '../src/panels.ts';

describe('window buttons', () => {
  it('name the window without its key', () => {
    expect(buttonLabel('Bag (I)', 'KeyI')).toBe('Bag');
    expect(buttonLabel('Slot (1)', 'Digit1')).toBe('Slot');
    expect(buttonLabel('Sound', 'KeyO')).toBe('Sound');
    // Brackets that mean something else stay.
    expect(buttonLabel('Map (old)', 'KeyM')).toBe('Map (old)');
  });
});
