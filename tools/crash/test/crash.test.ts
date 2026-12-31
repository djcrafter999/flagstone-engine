import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteStorage } from '@flagstone-engine/server';
import { afterAll, describe, expect, it } from 'vitest';
import {
  applySave,
  type CrashPlan,
  type JournalLine,
  normalized,
  PLAYERS,
  SAVE_TICKS,
  START_COINS,
  START_GEMS,
  sameState,
  storedState,
  totals,
  type WorldState,
} from '../src/game.ts';

/**
 * Kills a game server with SIGKILL: between saves, inside a save
 * before it commits and at random moments, each time restarting on the same
 * database. After every kill the database opens, holds exactly the saves
 * that committed, never duplicates or loses an item, and is at most one save
 * interval behind the world as it was when it died (docs/deploy.md, "What a
 * crash loses"). `CRASH_SEED` replays the random kill delays.
 */

const CHILD = new URL('../src/child.ts', import.meta.url).pathname;
const dir = mkdtempSync(join(tmpdir(), 'flagstone-crash-'));
const db = join(dir, 'game.db');
afterAll(() => {
  if (process.env.CRASH_KEEP === undefined) rmSync(dir, { recursive: true, force: true });
});

const SEED = Number(process.env.CRASH_SEED ?? Date.now() % 100_000);
function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}
const rand = lcg(SEED);

function read(): WorldState {
  const storage = new SqliteStorage({ path: db });
  try {
    return storedState(storage);
  } finally {
    storage.close();
  }
}

/** Runs the child with a plan until it dies; for `external`, kills it some time after it is ready. */
async function run(name: string, plan: CrashPlan): Promise<JournalLine[]> {
  const journal = join(dir, `${name}.jsonl`);
  const child = spawn(process.execPath, [CHILD, db, journal, JSON.stringify(plan)], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr?.on('data', (d: Buffer) => {
    stderr += d.toString();
  });
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((done) =>
    child.once('exit', (code, signal) => done({ code, signal })),
  );
  const watchdog = setTimeout(() => child.kill('SIGTERM'), 30_000);
  if (plan.kind === 'external') {
    const delay = 50 + Math.floor(rand() * 600);
    child.stdout?.on('data', (d: Buffer) => {
      if (d.toString().includes('ready')) setTimeout(() => child.kill('SIGKILL'), delay);
    });
  }
  const { code, signal } = await exited;
  clearTimeout(watchdog);
  expect({ code, signal }, `${name} died by SIGKILL; its stderr:\n${stderr}`).toEqual({
    code: null,
    signal: 'SIGKILL',
  });
  return readFileSync(journal, 'utf8')
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => JSON.parse(line) as JournalLine);
}

const EVERYTHING = { gems: START_GEMS * PLAYERS.length, coins: START_COINS * PLAYERS.length };

/** The checks after every kill. */
function survived(name: string, lines: readonly JournalLine[], before: WorldState | null, after: WorldState): void {
  const ready = lines.find((l) => l.type === 'ready');
  if (ready === undefined) throw new Error(`${name}: the child never got ready`);
  // The restart found the database as the last run left it.
  if (before !== null) expect(normalized(ready.state), `${name}: state at restart`).toEqual(normalized(before));

  // It opens (read() before this call), and holds every committed save and
  // nothing of one cut off by the plan. A save under way when the test killed
  // the process from outside may or may not have committed.
  let committed = ready.state;
  let pending: { state: WorldState; tick: number; dies: boolean } | null = null;
  let lastSave: { tick: number; state: WorldState } | null = null;
  for (const l of lines) {
    if (l.type === 'saving') pending = l;
    if (l.type === 'saved' && pending !== null) {
      committed = applySave(committed, pending.state);
      // Every save on the way is a state that a crash could have left.
      expect(totals(committed), `${name}: gems and coins in the save of tick ${pending.tick}`).toEqual(EVERYTHING);
      lastSave = { tick: pending.tick, state: committed };
      pending = null;
    }
  }
  const withPending = pending === null || pending.dies ? null : applySave(committed, pending.state);
  const holds = (s: WorldState): boolean => sameState(s, after);
  if (withPending !== null && holds(withPending)) committed = withPending;
  else pending = null;
  expect(normalized(after), `${name}: what the database holds`).toEqual(normalized(committed));

  // No item duplicated or lost, whatever was cut off.
  expect(totals(after), `${name}: gems and coins in the world`).toEqual(EVERYTHING);

  // At most one save interval of progress lost: the database is the world as
  // it was at the end of a tick no more than SAVE_TICKS before the last one.
  const ticks = lines.flatMap((l) => (l.type === 'tick' ? [l] : []));
  const last = ticks.at(-1)?.tick ?? 0;
  // A save at the end of a tick that died before the tick's journal line:
  // the database is the world at that tick, which no tick line shows.
  const unjournaled = lastSave !== null && lastSave.tick > last ? [lastSave] : [];
  const same = [{ tick: 0, state: ready.state }, ...ticks, ...unjournaled].filter((t) => holds(t.state));
  // A save that committed as the process died: its tick may not have ended.
  const at = pending?.tick ?? same.at(-1)?.tick;
  expect(at, `${name}: the database matches the world at some tick`).toBeDefined();
  expect(last - (at ?? 0), `${name}: ticks of progress lost (save interval ${SAVE_TICKS})`).toBeLessThanOrEqual(
    SAVE_TICKS,
  );
}

it('compares what is held, not the order it was written in', () => {
  const empty: WorldState = { characters: {}, ground: {}, chests: {}, walls: {}, bank: {} };
  const saved = applySave({ ...empty, bank: { 'char:2': 1 } }, { ...empty, bank: { 'char:1': 1 } });
  expect(sameState(saved, { ...empty, bank: { 'char:1': 1, 'char:2': 1 } })).toBe(true);
  expect(sameState(saved, { ...empty, bank: { 'char:1': 1 } })).toBe(false);
});

describe(`crash test (CRASH_SEED=${SEED})`, () => {
  let state: WorldState | null = null;
  const kill = async (name: string, plan: CrashPlan): Promise<JournalLine[]> => {
    const lines = await run(name, plan);
    const before = state;
    state = read();
    survived(name, lines, before, state);
    return lines;
  };

  it('loses at most one save interval when killed between saves', async () => {
    await kill('between-saves', { kind: 'atTick', tick: 33 });
    await kill('between-saves-later', { kind: 'atTick', tick: 71 });
  });

  it('keeps the previous save when killed inside an interval save', async () => {
    const lines = await kill('in-interval-save', { kind: 'inSave', save: 'interval', fromTick: 60 });
    expect(lines.some((l) => l.type === 'saving' && l.dies && l.kind === 'interval')).toBe(true);
  });

  it('keeps a trade whole when killed inside or right after its save', async () => {
    const inside = await kill('in-trade-save', { kind: 'inSave', save: 'other', nth: 1 });
    expect(inside.some((l) => l.type === 'saving' && l.dies && l.kind === 'other')).toBe(true);
    await kill('after-trade-save', { kind: 'afterSave', nth: 1 });
  });

  it('keeps a dropped item when killed inside or right after a logout save', async () => {
    const inside = await kill('in-logout-save', { kind: 'inSave', save: 'other', nth: 2 });
    expect(inside.some((l) => l.type === 'saving' && l.dies && l.kind === 'other')).toBe(true);
    await kill('after-logout-save', { kind: 'afterSave', nth: 2 });
  });

  it('survives kills at random moments, restarting on the same database each time', async () => {
    for (let i = 0; i < 8; i++) await kill(`random-${i}`, { kind: 'external' });
  });
}, 120_000);
