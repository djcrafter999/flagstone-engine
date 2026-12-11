import { type ChildProcess, spawn } from 'node:child_process';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { connectBot } from '@flagstone-engine/bots';
import { SqliteStorage } from '@flagstone-engine/server';
import { asciiGame, writeGameFolder } from '@flagstone-engine/testkit';
import { afterEach, describe, expect, it } from 'vitest';

const BIN = fileURLToPath(new URL('../dist/bin.js', import.meta.url));
const SAVE_MS = 1000;
/** Ticks are 50 ms; a save can trail its interval by a tick, and the kill by scheduling. */
const SLACK_MS = 500;

const children: ChildProcess[] = [];
afterEach(() => {
  for (const c of children.splice(0)) if (c.exitCode === null) c.kill('SIGKILL');
});

/** Starts `flagstone dev` in a child process and resolves with its URL. */
function startServer(dir: string, db: string): Promise<{ child: ChildProcess; url: string }> {
  const child = spawn(process.execPath, [BIN, 'dev', dir, '--port', '0', '--json', '--db', db], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  children.push(child);
  return new Promise((done, fail) => {
    let out = '';
    child.stdout?.on('data', (chunk: Buffer) => {
      out += chunk.toString();
      const line = out.split('\n').find((l) => l.startsWith('{'));
      if (line !== undefined) {
        const parsed: unknown = JSON.parse(line);
        if (typeof parsed === 'object' && parsed !== null && 'url' in parsed && typeof parsed.url === 'string')
          done({ child, url: parsed.url });
        else fail(new Error(line));
      }
    });
    child.on('exit', (code) => fail(new Error(`server exited with ${code}: ${out}`)));
  });
}

describe('kill -9 (M3 acceptance)', () => {
  it('after an abrupt stop the database opens cleanly and loses at most one save interval', async () => {
    const row = `#${'.'.repeat(60)}#`;
    const dir = writeGameFolder(
      asciiGame(['#'.repeat(62), row, '#'.repeat(62)], {
        config: { startPosition: { x: 1, y: 1 }, server: { saveIntervalMs: SAVE_MS } },
      }),
    );
    const db = join(dir, 'data', 'kill.db');
    const { child, url } = await startServer(dir, db);
    const bot = await connectBot(url, { name: 'runner' });

    // Walk east for a while, noting when each tile was reached.
    const timeline: { at: number; x: number }[] = [{ at: Date.now(), x: bot.self().x }];
    const until = Date.now() + 3 * SAVE_MS + 400;
    while (Date.now() < until) {
      expect(await bot.step('east')).toEqual({ ok: true });
      await bot.waitFor(() => !bot.self().moving);
      timeline.push({ at: Date.now(), x: bot.self().x });
    }
    const killedAt = Date.now();
    child.kill('SIGKILL');
    await new Promise((done) => child.once('exit', done));

    // The file opens, passes SQLite's integrity check, and needs no repair.
    const raw = new DatabaseSync(db);
    expect(raw.prepare('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' });
    raw.close();
    const storage = new SqliteStorage({ path: db });
    const saved = storage.characterByName('runner');
    storage.close();

    // The saved tile is one the runner stood on no longer than one save interval before the kill.
    const oldestAllowed = killedAt - SAVE_MS - SLACK_MS;
    const floor = [...timeline].reverse().find((t) => t.at <= oldestAllowed)?.x ?? 1;
    expect(saved?.x).toBeGreaterThanOrEqual(floor);
    expect(saved?.x).toBeLessThanOrEqual(timeline.at(-1)?.x ?? 0);
    expect(timeline.at(-1)?.x).toBeGreaterThan(10);
  }, 30_000);
});
