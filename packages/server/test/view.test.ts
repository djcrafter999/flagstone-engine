import { jsonClientCodec, PROTOCOL_VERSION, type ServerMessage } from '@flagstone-engine/protocol';
import type { MapId } from '@flagstone-engine/schema';
import { asciiGame, projectOf } from '@flagstone-engine/testkit';
import { describe, expect, it } from 'vitest';
import { GameServer } from '../src/index.ts';

/** 100 x 40 open field; players start at (2, 2); view radius 8. */
const FIELD = Array.from({ length: 40 }, () => '.'.repeat(100));

function setup() {
  const server = new GameServer({
    project: projectOf(asciiGame(FIELD, { config: { viewRadius: 8, startPosition: { x: 2, y: 2 } } })),
  });
  const connect = (name: string) => {
    const inbox: ServerMessage[] = [];
    const handle = server.openConnection({
      send: (frame) => {
        const decoded = jsonClientCodec.decode(frame);
        if (decoded.ok) inbox.push(decoded.message);
      },
      close: () => {},
    });
    const send = (message: Parameters<typeof jsonClientCodec.encode>[0]) =>
      handle.receive(jsonClientCodec.encode(message));
    const account = server.storage.createAccount({ username: name, credential: 'none', role: 'player', now: 0 });
    if (account === 'name_taken') throw new Error('unreachable');
    send({ t: 'hello', protocol: PROTOCOL_VERSION, gameId: 'test', token: server.accounts.issueToken(account.id) });
    send({ t: 'createCharacter', name });
    const list = inbox.at(-1);
    send({ t: 'selectCharacter', id: list?.t === 'characters' ? (list.characters[0]?.id ?? 0) : 0 });
    return { inbox, send };
  };
  const instance = server.world.instance('test:map' as MapId);
  if (instance === undefined) throw new Error('no instance');
  return { server, connect, instance };
}

describe('GameServer interest management (decision 0016)', () => {
  it('lists only the chunks around the player in enter, and serves only those', () => {
    const { connect } = setup();
    const a = connect('alice');
    const enter = a.inbox.find((m) => m.t === 'enter');
    expect(enter?.t === 'enter' && enter.chunkRefs.map((r) => [r.cx, r.cy])).toEqual([[0, 0]]);
    a.send({ t: 'needChunk', floor: 0, cx: 0, cy: 0 });
    a.send({ t: 'needChunk', floor: 0, cx: 2, cy: 0 });
    a.send({ t: 'needChunk', floor: 0, cx: 9, cy: 0 });
    expect(a.inbox.slice(-3)).toMatchObject([
      { t: 'chunk', cx: 0, cy: 0 },
      { t: 'error', code: 'chunk_not_in_view', fatal: false },
      { t: 'error', code: 'no_chunk', fatal: false },
    ]);
  });

  it('sends chunkRefs as the player walks into and out of chunks', () => {
    const { server, connect, instance } = setup();
    const a = connect('alice');
    const enter = a.inbox.find((m) => m.t === 'enter');
    if (enter?.t !== 'enter') throw new Error('no enter');
    const entity = instance.entities.ids().find((e) => e === enter.self);
    if (entity === undefined) throw new Error('no entity');
    instance.queueIntent({ entity, seq: 1, name: 'core:moveTo', data: { x: 50, y: 2, floor: 0 } });
    const refs = () => a.inbox.filter((m) => m.t === 'chunkRefs');
    for (let i = 0; i < 400 && refs().length < 2; i++) server.tick();
    expect(refs()[0]).toMatchObject({ add: [{ floor: 0, cx: 1, cy: 0 }], drop: [] });
    expect(refs()[1]).toMatchObject({ add: [], drop: [{ floor: 0, cx: 0, cy: 0 }] });
  });

  it('sends tile changes to players who have the chunk in view, with the new hash', () => {
    const { server, connect, instance } = setup();
    const a = connect('alice');
    const enter = a.inbox.find((m) => m.t === 'enter');
    const before = enter?.t === 'enter' ? enter.chunkRefs[0]?.hash : undefined;
    instance.setTile(4, 4, 0, 'ground', 2);
    instance.setTile(90, 4, 0, 'ground', 2);
    server.tick();
    const tiles = a.inbox.filter((m) => m.t === 'tiles');
    expect(tiles).toHaveLength(1);
    expect(tiles[0]).toMatchObject({ cx: 0, cy: 0, tiles: [{ x: 4, y: 4, layer: 'ground', tile: 2 }] });
    expect(tiles[0]?.t === 'tiles' && tiles[0].hash).not.toBe(before);
    expect(a.inbox.some((m) => m.t === 'event' && m.name === 'core:tileChanged')).toBe(false);
    // The served chunk has the change.
    a.send({ t: 'needChunk', floor: 0, cx: 0, cy: 0 });
    const chunk = a.inbox.at(-1);
    expect(chunk?.t === 'chunk' && chunk.layers[0]?.tiles[4 * 32 + 4]).toBe(2);
    expect(chunk?.t === 'chunk' && chunk.hash).toBe(tiles[0]?.t === 'tiles' && tiles[0].hash);
  });
});
