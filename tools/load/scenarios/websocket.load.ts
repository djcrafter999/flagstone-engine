import { type ChildProcess, spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { Bot, realtimeClock, webSocketTransport } from '@flagstone-engine/bots';
import { expect, test } from 'vitest';
import { actOnce, lcg, TICK_RATE } from '../src/scene.ts';

/**
 * M10 acceptance: 100 bots over real WebSockets (binary codec) against a
 * server in its own process, with the load scene's 1,000 NPCs, for
 * LOAD_MINUTES (default 5) real minutes. The server's p99 tick time stays
 * under the tick interval in every minute. On CI this runs on GitHub's
 * 2-core runner, bots and server on the same machine.
 */
const BOTS = Number(process.env.LOAD_BOTS ?? '100');
const MINUTES = Number(process.env.LOAD_MINUTES ?? '5');

interface Minute {
  count: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
  worstGapMs: number;
  players: number;
  rssMb: number;
}

test(`${BOTS} WebSocket bots and 1,000 NPCs for ${MINUTES} real minutes stay within the tick budget`, async () => {
  // LOAD_CPU_PROF=<dir> writes a CPU profile of the server (the profiling pass, decision 0051).
  const profile = process.env.LOAD_CPU_PROF;
  const flags = profile === undefined ? [] : ['--cpu-prof', '--cpu-prof-dir', profile];
  const script = new URL('../src/ws-server.ts', import.meta.url).pathname;
  const child: ChildProcess = spawn(process.execPath, [...flags, script, String(BOTS)], {
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const lines = createInterface({ input: child.stdout ?? process.stdin });
  const minutes: Minute[] = [];
  let resolveStart: (v: { url: string; game: string; tokens: string[] }) => void = () => {};
  const started = new Promise<{ url: string; game: string; tokens: string[] }>((r) => {
    resolveStart = r;
  });
  lines.on('line', (line) => {
    const value = JSON.parse(line) as Record<string, unknown>;
    if ('url' in value) resolveStart(value as { url: string; game: string; tokens: string[] });
    else {
      minutes.push(value as unknown as Minute);
      process.stderr.write(`server minute ${minutes.length}: ${line}\n`);
    }
  });
  const bots: Bot[] = [];
  try {
    const { url, game, tokens } = await started;
    const ws = `${url.replace('http', 'ws')}/ws`;
    for (const [i, token] of tokens.entries()) {
      const name = `bot${String(i).padStart(3, '0')}`;
      bots.push(
        await Bot.join(await webSocketTransport(ws, 'bin'), {
          name,
          gameId: game,
          token,
          clock: realtimeClock(TICK_RATE),
          history: 20,
          timeoutTicks: 400,
        }),
      );
    }
    process.stderr.write(`${bots.length} bots joined\n`);
    const rand = lcg(42);
    const end = Date.now() + MINUTES * 60_000 + 2_000;
    while (Date.now() < end) {
      for (const bot of bots) actOnce(bot, rand);
      await new Promise((r) => setTimeout(r, 1000));
    }
    const budget = 1000 / TICK_RATE;
    const hits = bots.reduce((n, b) => n + b.events().filter((e) => e.name === 'combat:hit').length, 0);
    const kb = bots.reduce((n, b) => n + b.bytesReceived, 0) / bots.length / (MINUTES * 60) / 1024;
    process.stderr.write(`budget ${budget} ms; hits seen ${hits}; ${kb.toFixed(2)} KB/s per bot\n`);
    expect(minutes.length).toBeGreaterThanOrEqual(MINUTES);
    for (const [i, m] of minutes.entries()) {
      expect(m.players, `players online in minute ${i + 1}`).toBe(BOTS);
      expect(m.p99, `p99 tick time in minute ${i + 1}`).toBeLessThan(budget);
    }
  } finally {
    for (const bot of bots) bot.close();
    child.kill('SIGTERM');
    await new Promise((r) => child.once('exit', r));
  }
});
