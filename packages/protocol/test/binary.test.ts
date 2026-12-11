import { describe, expect, it } from 'vitest';
import { MAX_DEPTH, MAX_KEY_LENGTH, MAX_KEYS, newKeyTables } from '../src/binary.ts';
import {
  BinaryDecodeError,
  binaryClientCodec,
  binaryServerCodecs,
  decodeBinary,
  encodeBinary,
  jsonServerCodec,
  MAX_INBOUND_BYTES,
  PROTOCOL_VERSION,
  type ServerMessage,
} from '../src/index.ts';

const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString('hex');
const bytes = (h: string): Uint8Array<ArrayBuffer> => new Uint8Array(Buffer.from(h, 'hex'));

describe('MessagePack encoding', () => {
  it.each([
    [null, 'c0'],
    [true, 'c3'],
    [false, 'c2'],
    [0, '00'],
    [127, '7f'],
    [128, 'cc80'],
    [256, 'cd0100'],
    [65536, 'ce00010000'],
    [-1, 'ff'],
    [-32, 'e0'],
    [-33, 'd0df'],
    [-129, 'd1ff7f'],
    [-32769, 'd2ffff7fff'],
    [0.5, 'cb3fe0000000000000'],
    [2 ** 32, 'cb41f0000000000000'],
    ['', 'a0'],
    ['a', 'a161'],
    ['x'.repeat(31), `bf${'78'.repeat(31)}`],
    ['x'.repeat(32), `d920${'78'.repeat(32)}`],
    [[], '90'],
    [[1, 'a'], '9201a161'],
    [{}, '80'],
    [{ t: 1 }, '81a17401'],
  ])('writes %j as the standard bytes', (value, expected) => {
    expect(hex(encodeBinary(value))).toBe(expected);
    expect(decodeBinary(bytes(expected))).toEqual(value);
  });

  it('drops undefined object values and writes non-finite numbers as null, like JSON', () => {
    const value = { a: undefined, b: Number.NaN, c: [undefined, Number.POSITIVE_INFINITY] };
    expect(decodeBinary(encodeBinary(value))).toEqual(JSON.parse(JSON.stringify(value)));
  });

  it('round-trips long strings, arrays and maps and non-ASCII text', () => {
    const value = {
      s: 'é'.repeat(300),
      emoji: '🗡️ sword',
      long: 'y'.repeat(70_000),
      arr: Array.from({ length: 70_000 }, (_, i) => i - 35_000),
      map: Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`k${i}`, { v: i / 3 }])),
    };
    expect(decodeBinary(encodeBinary(value))).toEqual(value);
  });

  it('reads 64-bit integers and float32 from other writers', () => {
    expect(decodeBinary(bytes('cf0000000100000000'))).toBe(2 ** 32);
    expect(decodeBinary(bytes('d3ffffffffffffffff'))).toBe(-1);
    expect(decodeBinary(bytes('ca3f000000'))).toBe(0.5);
  });

  it('keeps __proto__ as a plain key', () => {
    const decoded = decodeBinary(bytes('81a95f5f70726f746f5f5f81a16101')) as Record<string, unknown>;
    expect(Object.getPrototypeOf(decoded)).toBe(Object.prototype);
    expect(Object.keys(decoded)).toEqual(['__proto__']);
    expect(({} as Record<string, unknown>).a).toBeUndefined();
  });

  it.each([
    ['empty input', ''],
    ['a truncated string', 'a361'],
    ['a truncated int', 'cd01'],
    ['an array longer than the input', 'ddffffffff'],
    ['a map longer than the input', 'dfffffffff'],
    ['a number key', '810101'],
    ['bin data', 'c40100'],
    ['an ext type', 'd40100'],
    ['the never-used tag', 'c1'],
    ['trailing bytes', 'c0c0'],
    ['invalid UTF-8', 'a1ff'],
  ])('refuses %s', (_label, input) => {
    expect(() => decodeBinary(bytes(input))).toThrow(BinaryDecodeError);
  });

  it('refuses nesting deeper than the limit', () => {
    const deep = bytes(`${'91'.repeat(MAX_DEPTH + 2)}c0`);
    expect(() => decodeBinary(deep)).toThrow(BinaryDecodeError);
    expect(() => decodeBinary(bytes(`${'91'.repeat(MAX_DEPTH)}c0`))).not.toThrow();
  });
});

describe('key tables', () => {
  it('writes a key as a string once, then as its index', () => {
    const out = newKeyTables();
    const into = newKeyTables();
    const first = encodeBinary({ x: 1, y: 2 }, out);
    const second = encodeBinary({ y: 3, x: 4, z: 5 }, out);
    expect(hex(first)).toBe('82a17801a17902');
    expect(hex(second)).toBe('8301030004a17a05');
    expect(decodeBinary(first, into)).toEqual({ x: 1, y: 2 });
    expect(decodeBinary(second, into)).toEqual({ y: 3, x: 4, z: 5 });
  });

  it('keeps long keys and keys past the limit as strings on both sides', () => {
    const out = newKeyTables();
    const into = newKeyTables();
    const many = Object.fromEntries(Array.from({ length: MAX_KEYS + 10 }, (_, i) => [`k${i}`, i]));
    const long = { ['l'.repeat(MAX_KEY_LENGTH + 1)]: 1 };
    for (let round = 0; round < 3; round++) {
      expect(decodeBinary(encodeBinary(many, out), into)).toEqual(many);
      expect(decodeBinary(encodeBinary(long, out), into)).toEqual(long);
    }
    expect(out.written.size).toBe(MAX_KEYS);
    expect(into.read).toHaveLength(MAX_KEYS);
  });

  it('refuses an index that was never sent', () => {
    expect(() => decodeBinary(bytes('810501'), newKeyTables())).toThrow(BinaryDecodeError);
    expect(() => decodeBinary(bytes('810001'))).toThrow(BinaryDecodeError);
  });
});

describe('binary codec', () => {
  const binaryServerCodec = binaryServerCodecs().player;
  it('round-trips client and server messages', () => {
    const hello = { t: 'hello', protocol: PROTOCOL_VERSION, gameId: 'starter', token: 'abc' } as const;
    expect(binaryServerCodec.decode(binaryClientCodec().encode(hello))).toEqual({ ok: true, message: hello });
    const delta: ServerMessage = {
      t: 'delta',
      tick: 9,
      enter: [],
      update: [{ id: 1, c: { 'core:position': { x: 4, y: -2, floor: 0 } } }],
      leave: [2],
    };
    expect(binaryClientCodec().decode(binaryServerCodecs().player.encode(delta))).toEqual({ ok: true, message: delta });
  });

  it('is smaller than JSON for a typical delta', () => {
    const delta: ServerMessage = {
      t: 'delta',
      tick: 123_456,
      enter: [],
      update: Array.from({ length: 10 }, (_, i) => ({
        id: 1000 + i,
        c: { 'core:position': { x: 100 + i, y: 200, floor: 0 }, 'stats:health': { hp: 40, max: 50 } },
      })),
      leave: [],
    };
    const bin = encodeBinary(delta);
    expect(bin.byteLength).toBeLessThan(JSON.stringify(delta).length * 0.8);
  });

  it('refuses frames of the other codec, oversized frames and bad bytes', () => {
    expect(binaryServerCodec.decode('{"t":"ping","id":1}')).toEqual({ ok: false, error: 'wrong_codec' });
    expect(jsonServerCodec.decode(encodeBinary({ t: 'ping', id: 1 }))).toEqual({ ok: false, error: 'wrong_codec' });
    expect(binaryServerCodec.decode(new Uint8Array(MAX_INBOUND_BYTES + 1))).toEqual({ ok: false, error: 'too_large' });
    expect(binaryServerCodec.decode(bytes('c1'))).toEqual({ ok: false, error: 'bad_binary' });
    expect(binaryServerCodec.decode(encodeBinary({ t: 'ack', seq: 1 }))).toEqual({ ok: false, error: 'bad_message' });
  });
});
