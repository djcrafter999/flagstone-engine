import { describe, expect, it } from 'vitest';
import {
  jsonClientCodec,
  jsonServerCodec,
  MAX_INBOUND_BYTES,
  PROTOCOL_VERSION,
  type ServerMessage,
  WorldMirror,
} from '../src/index.ts';

describe('JSON codec', () => {
  it('round-trips client messages', () => {
    const hello = { t: 'hello', protocol: PROTOCOL_VERSION, gameId: 'starter', token: 'abc' } as const;
    expect(jsonServerCodec.decode(jsonClientCodec.encode(hello))).toEqual({ ok: true, message: hello });
    const intent = { t: 'intent', seq: 3, name: 'core:step', data: { dir: 'north' } } as const;
    expect(jsonServerCodec.decode(jsonClientCodec.encode(intent))).toEqual({ ok: true, message: intent });
  });

  it('round-trips server messages', () => {
    const delta: ServerMessage = {
      t: 'delta',
      tick: 9,
      enter: [],
      update: [{ id: 1, c: { 'core:name': { name: 'a' } } }],
      leave: [2],
    };
    expect(jsonClientCodec.decode(jsonServerCodec.encode(delta))).toEqual({ ok: true, message: delta });
  });

  it.each([
    ['not JSON', '{nope', 'bad_json'],
    ['an unknown type', '{"t":"fly"}', 'bad_message'],
    ['a missing field', '{"t":"intent","name":"core:step"}', 'bad_message'],
    ['an extra field', '{"t":"ping","id":1,"admin":true}', 'bad_message'],
    ['a negative seq', '{"t":"intent","seq":-1,"name":"x","data":null}', 'bad_message'],
    ['a server-only type', '{"t":"ack","seq":1}', 'bad_message'],
    ['a JSON scalar', '42', 'bad_message'],
    ['an oversized frame', `{"t":"ping","id":1,"pad":"${'x'.repeat(MAX_INBOUND_BYTES)}"}`, 'too_large'],
  ])('rejects %s', (_label, frame, error) => {
    expect(jsonServerCodec.decode(frame)).toEqual({ ok: false, error });
  });
});

describe('WorldMirror', () => {
  it('tracks entities and tiles from enter, delta and chunk', () => {
    const m = new WorldMirror();
    m.apply({
      t: 'enter',
      mapId: 'starter:town',
      instance: 'shared',
      self: 1,
      tick: 5,
      map: {
        width: 40,
        height: 2,
        tileSize: 32,
        properties: {},
        floors: [0],
        tilesets: ['starter:tiles'],
        layers: [{ id: 'ground', pass: 'ground' }],
      },
      entities: [{ id: 1, c: { 'core:name': { name: 'a' }, 'core:position': { x: 1, y: 1 } } }],
      chunkRefs: [
        { floor: 0, cx: 0, cy: 0, hash: 'h0' },
        { floor: 0, cx: 1, cy: 0, hash: 'h1' },
      ],
    });
    expect(m.missingChunks()).toHaveLength(2);
    const tiles = Array.from({ length: 1024 }, (_, i) => i % 7);
    m.apply({ t: 'chunk', floor: 0, cx: 1, cy: 0, hash: 'h1', layers: [{ id: 'ground', tiles }] });
    expect(m.missingChunks().map((r) => r.cx)).toEqual([0]);
    expect(m.tileAt(33, 1)).toBe(tiles[32 + 1]);
    expect(m.tileAt(1, 1)).toBe(-1);

    m.apply({
      t: 'delta',
      tick: 6,
      enter: [{ id: 2, c: {} }],
      update: [{ id: 1, c: { 'core:position': { x: 2, y: 1 } } }],
      leave: [],
    });
    expect(m.entities.get(1)).toEqual({ 'core:name': { name: 'a' }, 'core:position': { x: 2, y: 1 } });
    m.apply({ t: 'delta', tick: 7, enter: [], update: [], leave: [2] });
    expect([...m.entities.keys()]).toEqual([1]);
    expect(m.tick).toBe(7);
  });
  it('streams chunk refs, asks for each missing chunk once and applies tile changes', () => {
    const m = new WorldMirror();
    m.apply({
      t: 'enter',
      mapId: 'test:map',
      instance: 'shared',
      self: 1,
      tick: 0,
      map: {
        width: 96,
        height: 32,
        tileSize: 16,
        properties: {},
        floors: [0],
        tilesets: ['test:tiles'],
        layers: [{ id: 'ground', pass: 'ground' }],
      },
      entities: [],
      chunkRefs: [{ floor: 0, cx: 0, cy: 0, hash: 'a' }],
    });
    expect(m.chunksToRequest().map((r) => r.cx)).toEqual([0]);
    expect(m.chunksToRequest()).toEqual([]);
    const tiles = Array.from({ length: 1024 }, () => 0);
    m.apply({ t: 'chunk', floor: 0, cx: 0, cy: 0, hash: 'a', layers: [{ id: 'ground', tiles }] });
    m.apply({ t: 'chunkRefs', add: [{ floor: 0, cx: 1, cy: 0, hash: 'b' }], drop: [{ floor: 0, cx: 0, cy: 0 }] });
    expect(m.chunkRefs().map((r) => r.cx)).toEqual([1]);
    expect(m.inView(0, 0, 0)).toBe(false);
    expect(m.chunksToRequest().map((r) => r.cx)).toEqual([1]);
    // Coming back to a cached chunk with the same hash needs no request.
    m.apply({ t: 'chunkRefs', add: [{ floor: 0, cx: 0, cy: 0, hash: 'a' }], drop: [] });
    expect(m.chunksToRequest()).toEqual([]);
    const version = m.tileVersion;
    m.apply({ t: 'tiles', floor: 0, cx: 0, cy: 0, hash: 'c', tiles: [{ x: 3, y: 2, layer: 'ground', tile: 5 }] });
    expect(m.tileAt(3, 2)).toBe(5);
    expect(m.tileVersion).toBeGreaterThan(version);
    expect(m.missingChunks().map((r) => r.cx)).toEqual([1]);
  });
});
