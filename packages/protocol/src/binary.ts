/**
 * A MessagePack encoding of plain JSON-like values (decision 0048).
 *
 * Only the types JSON has are written: nil, booleans, numbers, strings,
 * arrays and maps with string keys. Object keys whose value is `undefined`
 * are skipped, as `JSON.stringify` does. Integers use the smallest
 * MessagePack integer type; other numbers are float64. The decoder also
 * reads float32 and 64-bit integers so frames from other MessagePack
 * writers decode, and refuses bin, ext and non-string keys.
 */

// Both exist in Node and browsers; the iso lib (no DOM, no Node types) does not declare them.
declare const TextEncoder: new () => {
  encodeInto(source: string, destination: Uint8Array): { read: number; written: number };
};
declare const TextDecoder: new (label: string, options: { fatal: boolean }) => { decode(input: Uint8Array): string };

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8', { fatal: true });

/** Why a binary frame could not be decoded. */
export class BinaryDecodeError extends Error {}

function headerSize(n: number): number {
  return n < 32 ? 1 : n < 0x100 ? 2 : n < 0x10000 ? 3 : 5;
}

class Writer {
  private buf = new Uint8Array(1024);
  private view = new DataView(this.buf.buffer);
  pos = 0;

  private ensure(n: number): void {
    if (this.pos + n <= this.buf.length) return;
    let size = this.buf.length * 2;
    while (size < this.pos + n) size *= 2;
    const next = new Uint8Array(size);
    next.set(this.buf.subarray(0, this.pos));
    this.buf = next;
    this.view = new DataView(next.buffer);
  }

  u8(v: number): void {
    this.ensure(1);
    this.buf[this.pos++] = v;
  }

  tag8(tag: number, v: number): void {
    this.ensure(2);
    this.buf[this.pos++] = tag;
    this.view.setUint8(this.pos, v);
    this.pos += 1;
  }

  tag16(tag: number, v: number): void {
    this.ensure(3);
    this.buf[this.pos++] = tag;
    this.view.setUint16(this.pos, v);
    this.pos += 2;
  }

  tag32(tag: number, v: number): void {
    this.ensure(5);
    this.buf[this.pos++] = tag;
    this.view.setUint32(this.pos, v);
    this.pos += 4;
  }

  tagI8(tag: number, v: number): void {
    this.ensure(2);
    this.buf[this.pos++] = tag;
    this.view.setInt8(this.pos, v);
    this.pos += 1;
  }

  tagI16(tag: number, v: number): void {
    this.ensure(3);
    this.buf[this.pos++] = tag;
    this.view.setInt16(this.pos, v);
    this.pos += 2;
  }

  tagI32(tag: number, v: number): void {
    this.ensure(5);
    this.buf[this.pos++] = tag;
    this.view.setInt32(this.pos, v);
    this.pos += 4;
  }

  f64(v: number): void {
    this.ensure(9);
    this.buf[this.pos++] = 0xcb;
    this.view.setFloat64(this.pos, v);
    this.pos += 8;
  }

  str(s: string): void {
    // A UTF-8 string is at most 3 bytes per UTF-16 unit: reserve the header
    // for that, write the bytes, then move them left if a shorter header fits.
    const max = s.length * 3;
    this.ensure(max + 5);
    const reserved = headerSize(max);
    const { written: n } = textEncoder.encodeInto(s, this.buf.subarray(this.pos + reserved));
    const header = headerSize(n);
    if (header !== reserved) this.buf.copyWithin(this.pos + header, this.pos + reserved, this.pos + reserved + n);
    if (header === 1) this.buf[this.pos] = 0xa0 | n;
    else if (header === 2) {
      this.buf[this.pos] = 0xd9;
      this.buf[this.pos + 1] = n;
    } else if (header === 3) {
      this.buf[this.pos] = 0xda;
      this.view.setUint16(this.pos + 1, n);
    } else {
      this.buf[this.pos] = 0xdb;
      this.view.setUint32(this.pos + 1, n);
    }
    this.pos += header + n;
  }

  bytes(): Uint8Array<ArrayBuffer> {
    return this.buf.slice(0, this.pos);
  }
}

function writeNumber(w: Writer, v: number): void {
  // -0 is written as 0, as JSON does.
  if (Number.isInteger(v)) {
    if (v >= 0) {
      if (v < 0x80) {
        w.u8(v);
        return;
      }
      if (v < 0x100) {
        w.tag8(0xcc, v);
        return;
      }
      if (v < 0x10000) {
        w.tag16(0xcd, v);
        return;
      }
      if (v < 0x100000000) {
        w.tag32(0xce, v);
        return;
      }
    } else {
      if (v >= -32) {
        w.u8(v & 0xff);
        return;
      }
      if (v >= -0x80) {
        w.tagI8(0xd0, v);
        return;
      }
      if (v >= -0x8000) {
        w.tagI16(0xd1, v);
        return;
      }
      if (v >= -0x80000000) {
        w.tagI32(0xd2, v);
        return;
      }
    }
  }
  w.f64(v);
}

function writeValue(w: Writer, v: unknown, depth: number, keys: Map<string, number> | null): void {
  if (depth > MAX_DEPTH) throw new Error('The value is nested too deeply to encode.');
  switch (typeof v) {
    case 'string':
      w.str(v);
      return;
    case 'number':
      // JSON writes non-finite numbers as null.
      if (Number.isFinite(v)) writeNumber(w, v);
      else w.u8(0xc0);
      return;
    case 'boolean':
      w.u8(v ? 0xc3 : 0xc2);
      return;
    case 'object': {
      if (v === null) {
        w.u8(0xc0);
        return;
      }
      if (Array.isArray(v)) {
        const n = v.length;
        if (n < 16) w.u8(0x90 | n);
        else if (n < 0x10000) w.tag16(0xdc, n);
        else w.tag32(0xdd, n);
        for (const item of v) writeValue(w, item === undefined ? null : item, depth + 1, keys);
        return;
      }
      const record = v as Record<string, unknown>;
      let n = 0;
      for (const key in record) if (Object.hasOwn(record, key) && record[key] !== undefined) n += 1;
      if (n < 16) w.u8(0x80 | n);
      else if (n < 0x10000) w.tag16(0xde, n);
      else w.tag32(0xdf, n);
      for (const key in record) {
        if (!Object.hasOwn(record, key)) continue;
        const item = record[key];
        if (item === undefined) continue;
        writeKey(w, key, keys);
        writeValue(w, item, depth + 1, keys);
      }
      return;
    }
    default:
      // undefined, functions, symbols, bigints: JSON has none of them.
      w.u8(0xc0);
      return;
  }
}

/** Deepest nesting the encoder writes and the decoder accepts. */
export const MAX_DEPTH = 64;
/** Most map keys one connection remembers in each direction. */
export const MAX_KEYS = 1024;
/** Longest map key (in UTF-16 units) that is remembered. */
export const MAX_KEY_LENGTH = 32;

function remembered(key: string): boolean {
  return key.length <= MAX_KEY_LENGTH;
}

function writeKey(w: Writer, key: string, keys: Map<string, number> | null): void {
  if (keys !== null) {
    const ref = keys.get(key);
    if (ref !== undefined) {
      writeNumber(w, ref);
      return;
    }
    if (keys.size < MAX_KEYS && remembered(key)) keys.set(key, keys.size);
  }
  w.str(key);
}

/**
 * The map keys one side of a connection has written or read, in order
 * (decision 0048). A key's first appearance is written as a string; later
 * ones as its index, an integer key. Both ends keep a table per direction
 * and must see every frame in order, so a table belongs to one connection.
 */
export interface KeyTables {
  readonly written: Map<string, number>;
  readonly read: string[];
}

/** Fresh key tables for a new connection. */
export function newKeyTables(): KeyTables {
  return { written: new Map(), read: [] };
}

/**
 * Encodes a JSON-like value as MessagePack. With `tables`, map keys seen
 * before on this connection are written as integers.
 */
export function encodeBinary(value: unknown, tables?: KeyTables): Uint8Array<ArrayBuffer> {
  const w = new Writer();
  writeValue(w, value, 0, tables?.written ?? null);
  return w.bytes();
}

class Reader {
  pos = 0;
  private readonly view: DataView;
  private readonly buf: Uint8Array;
  constructor(buf: Uint8Array) {
    this.buf = buf;
    this.view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  }

  need(n: number): void {
    if (this.pos + n > this.buf.length) throw new BinaryDecodeError('truncated');
  }

  u8(): number {
    this.need(1);
    return this.view.getUint8(this.pos++);
  }

  read(n: 1 | 2 | 4 | 8, signed: boolean): number {
    this.need(n);
    const at = this.pos;
    this.pos += n;
    switch (n) {
      case 1:
        return signed ? this.view.getInt8(at) : this.view.getUint8(at);
      case 2:
        return signed ? this.view.getInt16(at) : this.view.getUint16(at);
      case 4:
        return signed ? this.view.getInt32(at) : this.view.getUint32(at);
      default:
        return Number(signed ? this.view.getBigInt64(at) : this.view.getBigUint64(at));
    }
  }

  float(n: 4 | 8): number {
    this.need(n);
    const at = this.pos;
    this.pos += n;
    return n === 4 ? this.view.getFloat32(at) : this.view.getFloat64(at);
  }

  str(n: number): string {
    this.need(n);
    const at = this.pos;
    this.pos += n;
    try {
      return textDecoder.decode(this.buf.subarray(at, at + n));
    } catch {
      throw new BinaryDecodeError('bad_utf8');
    }
  }
}

function readKey(r: Reader, keys: string[] | null): string {
  const tag = r.u8();
  let key: string;
  if ((tag & 0xe0) === 0xa0) key = r.str(tag & 0x1f);
  else if (tag === 0xd9) key = r.str(r.read(1, false));
  else if (tag === 0xda) key = r.str(r.read(2, false));
  else if (tag === 0xdb) key = r.str(r.read(4, false));
  else if (keys !== null && (tag < 0x80 || tag === 0xcc || tag === 0xcd)) {
    const ref = tag < 0x80 ? tag : r.read(tag === 0xcc ? 1 : 2, false);
    const found = keys[ref];
    if (found === undefined) throw new BinaryDecodeError('bad_key');
    return found;
  } else throw new BinaryDecodeError('bad_key');
  if (keys !== null && keys.length < MAX_KEYS && remembered(key)) keys.push(key);
  return key;
}

function readArray(r: Reader, n: number, depth: number, keys: string[] | null): unknown[] {
  // Every element takes at least one byte: a length beyond the rest is a lie.
  r.need(n);
  const out: unknown[] = new Array(n);
  for (let i = 0; i < n; i++) out[i] = readValue(r, depth + 1, keys);
  return out;
}

function readMap(r: Reader, n: number, depth: number, keys: string[] | null): Record<string, unknown> {
  r.need(n * 2);
  const out: Record<string, unknown> = {};
  for (let i = 0; i < n; i++) {
    const key = readKey(r, keys);
    const value = readValue(r, depth + 1, keys);
    // Like JSON.parse: `__proto__` becomes an own property, never the prototype.
    if (key === '__proto__')
      Object.defineProperty(out, key, { value, enumerable: true, writable: true, configurable: true });
    else out[key] = value;
  }
  return out;
}

function readValue(r: Reader, depth: number, keys: string[] | null): unknown {
  if (depth > MAX_DEPTH) throw new BinaryDecodeError('too_deep');
  const tag = r.u8();
  if (tag < 0x80) return tag;
  if (tag >= 0xe0) return tag - 0x100;
  if ((tag & 0xf0) === 0x80) return readMap(r, tag & 0x0f, depth, keys);
  if ((tag & 0xf0) === 0x90) return readArray(r, tag & 0x0f, depth, keys);
  if ((tag & 0xe0) === 0xa0) return r.str(tag & 0x1f);
  switch (tag) {
    case 0xc0:
      return null;
    case 0xc2:
      return false;
    case 0xc3:
      return true;
    case 0xca:
      return r.float(4);
    case 0xcb:
      return r.float(8);
    case 0xcc:
      return r.read(1, false);
    case 0xcd:
      return r.read(2, false);
    case 0xce:
      return r.read(4, false);
    case 0xcf:
      return r.read(8, false);
    case 0xd0:
      return r.read(1, true);
    case 0xd1:
      return r.read(2, true);
    case 0xd2:
      return r.read(4, true);
    case 0xd3:
      return r.read(8, true);
    case 0xd9:
      return r.str(r.read(1, false));
    case 0xda:
      return r.str(r.read(2, false));
    case 0xdb:
      return r.str(r.read(4, false));
    case 0xdc:
      return readArray(r, r.read(2, false), depth, keys);
    case 0xdd:
      return readArray(r, r.read(4, false), depth, keys);
    case 0xde:
      return readMap(r, r.read(2, false), depth, keys);
    case 0xdf:
      return readMap(r, r.read(4, false), depth, keys);
    default:
      // bin, ext and the never-used tag: JSON has no such values.
      throw new BinaryDecodeError('unsupported_type');
  }
}

/**
 * Decodes one MessagePack value that fills the whole buffer. Throws
 * `BinaryDecodeError`. With `tables`, integer map keys refer to keys read
 * earlier on this connection.
 */
export function decodeBinary(bytes: Uint8Array, tables?: KeyTables): unknown {
  const r = new Reader(bytes);
  const value = readValue(r, 0, tables?.read ?? null);
  if (r.pos !== bytes.length) throw new BinaryDecodeError('trailing_bytes');
  return value;
}
