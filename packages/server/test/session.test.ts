import { jsonClientCodec, jsonServerCodec, PROTOCOL_VERSION, type ServerMessage } from '@flagstone-engine/protocol';
import { asciiGame, projectOf } from '@flagstone-engine/testkit';
import { describe, expect, it } from 'vitest';
import { GameServer } from '../src/index.ts';

const ROWS = ['#####', '#...#', '#...#', '#####'];

function setup(
  options: { intentBurst?: number; idleTimeoutMs?: number; lingerMs?: number; messageBurst?: number } = {},
) {
  const { lingerMs, ...rest } = options;
  const config = lingerMs === undefined ? {} : { server: { lingerMs } };
  const server = new GameServer({ project: projectOf(asciiGame(ROWS, { config })), ...rest });
  const tokenFor = (name: string): string => {
    const account =
      server.storage.accountByName(name) ??
      server.storage.createAccount({ username: name, credential: 'none', role: 'player', now: 0 });
    if (account === 'name_taken') throw new Error('unreachable');
    return server.accounts.issueToken(account.id);
  };
  const connect = () => {
    const inbox: ServerMessage[] = [];
    let closed: string | null = null;
    const handle = server.openConnection({
      send: (frame) => {
        const decoded = jsonClientCodec.decode(frame);
        if (decoded.ok) inbox.push(decoded.message);
      },
      close: (reason) => {
        closed = reason;
      },
    });
    const send = (message: Parameters<typeof jsonClientCodec.encode>[0]) =>
      handle.receive(jsonClientCodec.encode(message));
    const hello = (name: string, extra: { protocol?: number; gameId?: string; token?: string } = {}) =>
      send({
        t: 'hello',
        protocol: extra.protocol ?? PROTOCOL_VERSION,
        gameId: extra.gameId ?? 'test',
        token: extra.token ?? tokenFor(name),
      });
    /** hello, then create the character `name` and play it. */
    const join = (name: string) => {
      hello(name);
      send({ t: 'createCharacter', name });
      const list = inbox.at(-1);
      const id = list?.t === 'characters' ? list.characters.find((c) => c.name === name)?.id : undefined;
      if (id === undefined) throw new Error(`no character: ${JSON.stringify(inbox)}`);
      send({ t: 'selectCharacter', id });
    };
    return { inbox, handle, send, hello, join, closed: () => closed, types: () => inbox.map((m) => m.t) };
  };
  return { server, connect };
}

describe('GameServer sessions', () => {
  it('welcomes an account, creates and selects a character, and sends the enter snapshot', () => {
    const { connect } = setup();
    const c = connect();
    c.join('alice');
    expect(c.types()).toEqual(['welcome', 'characters', 'enter']);
    expect(c.inbox[0]).toMatchObject({ account: { name: 'alice', role: 'player' }, characters: [] });
    expect(c.inbox[1]).toMatchObject({ characters: [{ name: 'alice', mapId: 'test:map' }] });
    const enter = c.inbox[2];
    expect(enter?.t === 'enter' && enter.entities.map((e) => e.c['core:name'])).toEqual([{ name: 'alice' }]);
    // core:player is owner-only and core:blocker is not replicated.
    expect(enter?.t === 'enter' && Object.keys(enter.entities[0]?.c ?? {}).sort()).toEqual([
      'core:movement',
      'core:name',
      'core:player',
      'core:position',
      'core:sprite',
    ]);
  });

  it.each([
    [{ protocol: 999 }, 'alice', 'protocol_mismatch'],
    [{ gameId: 'other' }, 'alice', 'wrong_game'],
    [{ token: 'made-up' }, 'alice', 'bad_token'],
  ])('refuses hello %j as %s with %s', (extra, name, code) => {
    const c = setup().connect();
    c.hello(name, extra);
    expect(c.inbox).toEqual([expect.objectContaining({ t: 'error', code, fatal: true })]);
    expect(c.closed()).toBe(code);
  });

  it('lets a second login to the same account take over the character', () => {
    const { connect, server } = setup();
    const first = connect();
    first.join('alice');
    const entity = server.players()[0]?.entity;
    const second = connect();
    second.hello('alice');
    expect(first.inbox.at(-1)).toEqual({ t: 'kick', reason: 'logged_in_elsewhere' });
    expect(first.closed()).toBe('logged_in_elsewhere');
    expect(second.types()).toEqual(['welcome', 'enter']);
    expect(second.inbox[0]).toMatchObject({ t: 'welcome', characters: [{ name: 'alice' }], resumed: 1 });
    expect(second.inbox[1]).toMatchObject({ t: 'enter', self: entity });
    expect(server.players()).toMatchObject([{ name: 'alice', entity, online: true }]);
  });

  it('a lobby login is simply replaced', () => {
    const { connect } = setup();
    const first = connect();
    first.hello('alice');
    const second = connect();
    second.hello('alice');
    expect(first.closed()).toBe('logged_in_elsewhere');
    expect(second.inbox[0]).toMatchObject({ t: 'welcome', resumed: null });
  });

  it('keeps a disconnected character for lingerMs, resumes it on reconnect, and drops it after', () => {
    const { connect, server } = setup({ lingerMs: 1000 });
    const a = connect();
    a.join('alice');
    const watcher = connect();
    watcher.join('bob');
    const entity = server.players()[0]?.entity;
    a.handle.closed();
    for (let i = 0; i < 10; i++) server.tick();
    expect(server.players()).toMatchObject([
      { name: 'alice', online: false },
      { name: 'bob', online: true },
    ]);
    expect(watcher.inbox.some((m) => m.t === 'delta' && m.leave.length > 0)).toBe(false);
    const back = connect();
    back.hello('alice');
    expect(back.inbox[1]).toMatchObject({ t: 'enter', self: entity });
    back.handle.closed();
    for (let i = 0; i < 21; i++) server.tick();
    expect(server.players().map((p) => p.name)).toEqual(['bob']);
    expect(watcher.inbox.some((m) => m.t === 'delta' && m.leave.includes(entity ?? 0))).toBe(true);
    const later = connect();
    later.hello('alice');
    expect(later.inbox).toEqual([expect.objectContaining({ t: 'welcome', resumed: null })]);
  });

  it('checks character names, limits and ownership in the lobby', () => {
    const { connect } = setup();
    const a = connect();
    a.hello('alice');
    a.send({ t: 'createCharacter', name: 'no spaces!' });
    expect(a.inbox.at(-1)).toMatchObject({ t: 'error', code: 'bad_name', fatal: false });
    for (const n of ['a1', 'a2', 'a3', 'a4', 'a5']) a.send({ t: 'createCharacter', name: n });
    a.send({ t: 'createCharacter', name: 'a6' });
    expect(a.inbox.at(-1)).toMatchObject({ t: 'error', code: 'too_many_characters' });
    const b = connect();
    b.hello('bob');
    b.send({ t: 'createCharacter', name: 'A1' });
    expect(b.inbox.at(-1)).toMatchObject({ t: 'error', code: 'name_taken' });
    const list = a.inbox.filter((m) => m.t === 'characters').at(-1);
    const id = list?.t === 'characters' ? (list.characters[0]?.id ?? 0) : 0;
    b.send({ t: 'selectCharacter', id });
    b.send({ t: 'deleteCharacter', id });
    expect(b.inbox.slice(-2)).toMatchObject([{ code: 'no_character' }, { code: 'no_character' }]);
    b.send({ t: 'intent', seq: 1, name: 'core:step', data: { dir: 'east' } });
    expect(b.inbox.at(-1)).toMatchObject({ code: 'not_playing' });
    a.send({ t: 'deleteCharacter', id });
    expect(a.inbox.at(-1)).toMatchObject({ t: 'characters' });
    expect(a.inbox.at(-1)?.t === 'characters' && a.inbox.at(-1)).toMatchObject({ characters: { length: 4 } });
  });

  it('shows other players joining and leaving in deltas', () => {
    const { server, connect } = setup({ lingerMs: 0 });
    const a = connect();
    a.join('alice');
    const b = connect();
    b.join('bob');
    server.tick();
    const enterDelta = a.inbox.find((m) => m.t === 'delta');
    expect(enterDelta?.t === 'delta' && enterDelta.enter[0]?.c['core:name']).toEqual({ name: 'bob' });
    // bob's own snapshot already included both; no duplicate enter for bob.
    expect(b.inbox.some((m) => m.t === 'delta' && m.enter.length > 0)).toBe(false);
    b.handle.closed();
    server.tick();
    expect(a.inbox.at(-1)).toMatchObject({ t: 'delta', leave: [2] });
  });

  it('acks and rejects intents after the tick that handles them', () => {
    const { server, connect } = setup();
    const a = connect();
    a.join('alice');
    a.send({ t: 'intent', seq: 1, name: 'core:step', data: { dir: 'north' } });
    a.send({ t: 'intent', seq: 2, name: 'core:step', data: { dir: 'east' } });
    expect(a.types()).toEqual(['welcome', 'characters', 'enter']);
    server.tick();
    expect(a.inbox.filter((m) => m.t === 'ack' || m.t === 'reject')).toEqual([
      { t: 'reject', seq: 1, code: 'blocked' },
      { t: 'ack', seq: 2 },
    ]);
  });

  it('sends the delta before the ack, so the ack never arrives ahead of its state', () => {
    const { server, connect } = setup();
    const a = connect();
    a.join('alice');
    a.send({ t: 'intent', seq: 1, name: 'core:step', data: { dir: 'east' } });
    server.tick();
    expect(a.types().slice(3)).toEqual(['delta', 'ack']);
  });

  it('serves chunks on request and answers pings', () => {
    const { server, connect } = setup();
    const a = connect();
    a.join('alice');
    a.send({ t: 'needChunk', floor: 0, cx: 0, cy: 0 });
    a.send({ t: 'ping', id: 7 });
    a.send({ t: 'needChunk', floor: 0, cx: 5, cy: 0 });
    expect(a.inbox[3]).toMatchObject({ t: 'chunk', cx: 0, cy: 0 });
    expect(a.inbox[4]).toEqual({ t: 'pong', id: 7, serverTick: server.world.tick });
    expect(a.inbox[5]).toMatchObject({ t: 'error', code: 'no_chunk', fatal: false });
  });

  it('rejects intents over the rate limit', () => {
    const { server, connect } = setup({ intentBurst: 2 });
    const a = connect();
    a.join('alice');
    for (let seq = 1; seq <= 3; seq++) a.send({ t: 'intent', seq, name: 'core:face', data: { dir: 'west' } });
    expect(a.inbox.at(-1)).toEqual({ t: 'reject', seq: 3, code: 'rate_limited' });
    server.tick();
    expect(a.inbox.filter((m) => m.t === 'ack').length).toBe(2);
  });

  it('kicks a connection that floods any kind of message, and refills the bucket each tick', () => {
    const { server, connect } = setup({ messageBurst: 8 });
    const a = connect();
    a.join('alice');
    // hello, createCharacter and selectCharacter took 3; 5 more fit.
    const chunk = { t: 'needChunk', floor: 0, cx: 0, cy: 0 } as const;
    for (let i = 0; i < 5; i++) a.send(chunk);
    expect(a.closed()).toBe(null);
    server.tick();
    a.send(chunk);
    expect(a.closed()).toBe(null);
    for (let i = 0; i < 5; i++) a.send(chunk);
    expect(a.inbox.at(-1)).toEqual({ t: 'kick', reason: 'flooding' });
    expect(a.closed()).toBe('flooding');
  });

  it('drops a connection after repeated invalid messages and despawns its character', () => {
    const { server, connect } = setup();
    const a = connect();
    a.join('alice');
    for (let i = 0; i < 10; i++) a.handle.receive('{"t":"teleport"}');
    expect(a.inbox.at(-1)).toEqual({ t: 'kick', reason: 'protocol_violation' });
    expect(a.closed()).toBe('protocol_violation');
    expect(server.players()).toEqual([]);
  });

  it('drops oversized messages immediately', () => {
    const a = setup().connect();
    a.handle.receive(`{"t":"ping","id":1,"x":"${'x'.repeat(70_000)}"}`);
    expect(a.closed()).toBe('message_too_large');
  });

  it('kicks idle connections', () => {
    const { server, connect } = setup({ idleTimeoutMs: 1000 });
    const a = connect();
    a.join('alice');
    for (let i = 0; i < 20; i++) server.tick();
    expect(a.closed()).toBe(null);
    server.tick();
    expect(a.closed()).toBe('idle');
  });

  it('decodes nothing it should not', () => {
    expect(jsonServerCodec.decode('{"t":"hello"}').ok).toBe(false);
  });
});
