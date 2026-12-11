/**
 * The server side of the WebSocket load test (tools/load/scenarios/websocket.load.ts),
 * in its own process as in production: the load scene on `startHost` (real
 * WebSockets, wall-clock ticks). Prints one JSON line with the URL and a
 * session token per bot, then one line of tick statistics a minute.
 *
 *   node tools/load/src/ws-server.ts <bots>
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GameServer, SqliteStorage, startHost } from '@flagstone-engine/server';
import { projectOf } from '@flagstone-engine/testkit';
import { loadScene } from './scene.ts';

const bots = Number(process.argv[2] ?? '100');
const storage = new SqliteStorage({ path: ':memory:' });
const server = new GameServer({ project: projectOf(loadScene()), seed: 3, storage });
const tokens: string[] = [];
for (let i = 0; i < bots; i++) {
  const account = storage.createAccount({
    username: `bot${String(i).padStart(3, '0')}`,
    credential: 'load:no-password',
    role: 'player',
    now: Date.now(),
  });
  if (account === 'name_taken') throw new Error('account exists');
  tokens.push(server.accounts.issueToken(account.id));
}
const host = await startHost({
  server,
  gameDir: mkdtempSync(join(tmpdir(), 'tw-load-')),
  port: 0,
  mode: 'production',
});
const out = (value: unknown): void => {
  process.stdout.write(`${JSON.stringify(value)}\n`);
};
out({ url: host.url, game: server.config.id, tokens });

// Tick statistics of the last minute (the ring holds 1,200 ticks), and the
// longest gap between tick starts, which also counts message handling and GC.
let last = performance.now();
let worstGap = 0;
const tick = server.tick.bind(server);
server.tick = () => {
  const now = performance.now();
  worstGap = Math.max(worstGap, now - last);
  last = now;
  return tick();
};
const timer = setInterval(() => {
  const s = server.tickStats();
  out({
    ...s,
    worstGapMs: Math.round(worstGap),
    players: server.players().filter((p) => p.online).length,
    rssMb: Math.round(process.memoryUsage().rss / 2 ** 20),
  });
  worstGap = 0;
}, 60_000);
const stop = (): void => {
  clearInterval(timer);
  void host.close().then(() => process.exit(0));
};
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
