import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connectBot } from '@flagstone-engine/bots';
import { asciiGame, projectOf } from '@flagstone-engine/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { GameServer, type RunningHost, startHost } from '../src/index.ts';

const hosts: RunningHost[] = [];
afterEach(async () => {
  for (const h of hosts.splice(0)) await h.close();
});

async function start(options: { connectionsPerIp?: number; trustProxy?: boolean; name?: string; title?: string } = {}) {
  const config = {
    ...(options.connectionsPerIp === undefined ? {} : { server: { connectionsPerIp: options.connectionsPerIp } }),
    ...(options.name === undefined ? {} : { name: options.name }),
  };
  const project = projectOf(asciiGame(['#######', '#.....#', '#.....#', '#######'], { config }));
  const gameDir = mkdtempSync(join(tmpdir(), 'tw-game-'));
  mkdirSync(join(gameDir, 'content/tilesets'), { recursive: true });
  writeFileSync(join(gameDir, 'content/tilesets/tiles.png'), 'png-bytes');
  writeFileSync(join(gameDir, 'secret.txt'), 'nope');
  const clientDir = mkdtempSync(join(tmpdir(), 'tw-client-'));
  writeFileSync(join(clientDir, 'index.html'), `<!doctype html><title>${options.title ?? 'client'}</title>`);
  const host = await startHost({
    server: new GameServer({ project }),
    gameDir,
    clientDir,
    trustProxy: options.trustProxy === true,
  });
  hosts.push(host);
  return host;
}

describe('startHost', () => {
  it('serves health, content, listed assets and the client, and nothing else', async () => {
    const host = await start();
    const get = (path: string) => fetch(`${host.url}${path}`);
    expect(await (await get('/health')).json()).toMatchObject({ ok: true, game: 'test', players: 0 });
    const content = await (await get('/game/content.json')).json();
    expect(content).toMatchObject({
      id: 'test',
      tileSize: 16,
      tilesets: [{ image: '/game/assets/content/tilesets/tiles.png' }],
    });
    expect(await (await get('/game/assets/content/tilesets/tiles.png')).text()).toBe('png-bytes');
    expect((await get('/game/assets/secret.txt')).status).toBe(404);
    expect((await get('/game/assets/..%2F..%2Fetc%2Fpasswd')).status).toBe(404);
    expect(await (await get('/')).text()).toContain('<title>client</title>');
    expect((await get('/../../etc/passwd')).status).toBe(404);
  });

  it("puts the game's name in the built client's title, escaped", async () => {
    const host = await start({ title: 'Flagstone', name: "Tom & <b>Jerry</b> $& $'" });
    for (const path of ['/', '/index.html']) {
      const res = await fetch(`${host.url}${path}`);
      expect(res.headers.get('content-type')).toContain('text/html');
      expect(await res.text()).toBe("<!doctype html><title>Tom &amp; &lt;b&gt;Jerry&lt;/b&gt; $&amp; $'</title>");
    }
  });

  it('sends security headers with every response', async () => {
    const host = await start();
    for (const path of ['/', '/health', '/nope']) {
      const res = await fetch(`${host.url}${path}`);
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');
      expect(res.headers.get('x-frame-options')).toBe('SAMEORIGIN');
      expect(res.headers.get('content-security-policy')).toContain("frame-ancestors 'self'");
    }
  });

  it('limits open game sockets per remote address, but not loopback', async () => {
    const host = await start({ connectionsPerIp: 2, trustProxy: true });
    const wsUrl = `${host.url.replace('http', 'ws')}/ws`;
    const open = (from?: string): Promise<WebSocket | number> =>
      new Promise((done) => {
        const ws = new WebSocket(wsUrl, from === undefined ? {} : { headers: { 'x-forwarded-for': from } });
        ws.once('open', () => done(ws));
        ws.once('unexpected-response', (_req, res) => done(res.statusCode ?? 0));
        ws.once('error', () => done(-1));
      });
    const sockets: WebSocket[] = [];
    const keep = (r: WebSocket | number): WebSocket | number => {
      if (typeof r !== 'number') sockets.push(r);
      return r;
    };
    try {
      expect(typeof keep(await open('203.0.113.7'))).toBe('object');
      expect(typeof keep(await open('203.0.113.7'))).toBe('object');
      expect(keep(await open('203.0.113.7'))).toBe(429);
      expect(typeof keep(await open('203.0.113.8'))).toBe('object');
      for (let i = 0; i < 3; i++) expect(typeof keep(await open())).toBe('object');
      const first = sockets[0];
      if (first === undefined) throw new Error('no socket');
      await new Promise((done) => {
        first.once('close', done);
        first.close();
      });
      await new Promise((done) => setTimeout(done, 50));
      expect(typeof keep(await open('203.0.113.7'))).toBe('object');
    } finally {
      for (const ws of sockets) ws.close();
    }
  });

  it('stops within a moment while a client holds on to its connection', async () => {
    const host = await start();
    hosts.splice(hosts.indexOf(host), 1);
    const socket = connect(host.port, '127.0.0.1');
    const ended = new Promise((done) => socket.once('close', done));
    socket.on('error', () => {});
    // A request that never finishes, as a waiting page's kept connection looks to the server.
    await new Promise<void>((done) => socket.write('GET /health HTTP/1.1\r\nhost: x\r\n', () => done()));
    await fetch(`${host.url}/health`);
    const before = performance.now();
    await host.close();
    expect(performance.now() - before).toBeLessThan(5000);
    await ended;
  }, 15_000);

  it('two bots over real WebSockets see each other move', async () => {
    const host = await start();
    const alice = await connectBot(host.url, { name: 'alice' });
    const bob = await connectBot(host.url, { name: 'bob' });
    try {
      await alice.waitFor(() => alice.find('bob') !== undefined);
      const aliceId = alice.self().id;
      expect(await alice.moveTo(5, 2)).toEqual({ ok: true });
      await bob.waitFor(() => bob.see(aliceId)?.x === 5 && bob.see(aliceId)?.y === 2);
      expect(await alice.step('east')).toEqual({ ok: false, code: 'blocked' });
    } finally {
      alice.close();
      bob.close();
    }
  }, 15_000);
});
