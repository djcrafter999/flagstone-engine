import { describe, expect, it } from 'vitest';
import { canonicalJson, defineSystem, hashString, orderSystems } from '../src/index.ts';

const sys = (id: string, extra: { before?: string[]; after?: string[] } = {}) =>
  defineSystem({ id, run: () => {}, ...extra });

describe('orderSystems', () => {
  it('honours before/after and breaks ties by ID', () => {
    const order = orderSystems([sys('c'), sys('a', { after: ['b'] }), sys('b'), sys('d', { before: ['b'] })]);
    expect(order.map((s) => s.id)).toEqual(['c', 'd', 'b', 'a']);
  });

  it('rejects cycles', () => {
    expect(() => orderSystems([sys('a', { after: ['b'] }), sys('b', { after: ['a'] })])).toThrow(/cycle/);
  });
});

describe('hashing', () => {
  it('ignores key order', () => {
    expect(canonicalJson({ b: 1, a: [{ d: 2, c: 3 }] })).toBe('{"a":[{"c":3,"d":2}],"b":1}');
    expect(hashString('abc')).toMatch(/^[0-9a-f]{16}$/);
    expect(hashString('abc')).not.toBe(hashString('abd'));
  });
});
