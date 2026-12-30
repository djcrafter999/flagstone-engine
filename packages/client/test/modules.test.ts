import { Name, Position } from '@flagstone-engine/sim';
import { describe, expect, it } from 'vitest';
import { entityView, isTyping, mergeDecorations } from '../src/modules.ts';

describe('client module helpers', () => {
  it('reads components through their schemas', () => {
    const e = entityView(7, {
      [Position.id]: { x: 1, y: 2, floor: 0, facing: 'south' },
      [Name.id]: { wrong: true },
    });
    expect(e.position).toEqual({ x: 1, y: 2, floor: 0 });
    expect(e.get(Name)).toBeUndefined();
  });

  it('merges decorations: bars add up, the last colour wins', () => {
    expect(
      mergeDecorations([
        { bars: [{ value: 0.5, color: 'red' }], labelColor: 'white' },
        undefined,
        { bars: [{ value: 1, color: 'blue' }], labelColor: 'yellow', highlight: 'red' },
      ]),
    ).toEqual({
      bars: [
        { value: 0.5, color: 'red' },
        { value: 1, color: 'blue' },
      ],
      labelColor: 'yellow',
      highlight: 'red',
    });
    expect(mergeDecorations([])).toEqual({});
  });

  it('merges name tags field by field: the last one set wins, also an empty one', () => {
    expect(
      mergeDecorations([
        { label: 'Ada', labelOffset: 12, labelFrom: 'tile' },
        { label: '' },
        { labelOffset: 0 },
        { highlight: 'red' },
      ]),
    ).toEqual({ label: '', labelOffset: 0, labelFrom: 'tile', highlight: 'red' });
  });

  it('knows typing only happens in elements', () => {
    expect(isTyping(null)).toBe(false);
  });
});
