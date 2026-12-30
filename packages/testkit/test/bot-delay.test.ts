import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connectBot } from '@flagstone-engine/bots';
import type { EntityId } from '@flagstone-engine/schema';
import { GameServer, startHost } from '@flagstone-engine/server';
import { Movement } from '@flagstone-engine/sim';
import { describe, expect, it } from 'vitest';
import { asciiGame, projectOf, scenario, type TestWorld } from '../src/index.ts';

const ROWS = ['##########', '#........#', '#........#', '##########'];

/** Ticks after a step is sent until it starts on the server, and until the bot has the answer. */
async function stepTicks(world: TestWorld, name: string, dir: 'east' | 'south', delayTicks: number) {
  const bot = await world.bot(name, { delayTicks });
  const id = bot.self().id as EntityId;
  // Nothing of the join is still on its way.
  await world.advance({ ticks: 20 });
  const start = world.tick;
  let answered = -1;
  let started = -1;
  void bot.intent('core:step', { dir }).then((r) => {
    expect(r).toEqual({ ok: true });
    answered = world.tick - start;
  });
  while (answered < 0) {
    await world.nextTick();
    if (started < 0 && world.instance()?.entities.get(id, Movement)?.step != null) started = world.tick - start;
  }
  return { started, answered };
}

describe('bots with network delay', () => {
  scenario('a delay in ticks holds what a bot sends and what it gets', async (t) => {
    const world = await t.startGame(asciiGame(ROWS));
    const near = await stepTicks(world, 'near', 'east', 0);
    const far = await stepTicks(world, 'far', 'south', 3);
    expect(far).toEqual({ started: near.started + 3, answered: near.answered + 6 });
  });

  scenario('walking works with a delay, and the same run gives the same world', async (t) => {
    const run = async () => {
      const world = await t.startGame(asciiGame(ROWS), { seed: 7 });
      const [a, b] = [await world.bot('alice', { delayTicks: 4 }), await world.bot('bob', { delayTicks: 1 })];
      expect(await Promise.all([a.moveTo(8, 1), b.moveTo(7, 2)])).toEqual([{ ok: true }, { ok: true }]);
      return { tick: world.tick, hash: world.hash() };
    };
    expect(await run()).toEqual(await run());
  });

  scenario('a closed bot leaves after its delay, and a restart drops what was on its way', async (t) => {
    const world = await t.startGame(asciiGame(ROWS));
    const watcher = await world.bot('watcher');
    const alice = await world.bot('alice', { delayTicks: 5 });
    await watcher.waitFor(() => watcher.find('alice') !== undefined);
    void alice.intent('core:step', { dir: 'south' }).catch(() => undefined);
    world.restart();
    const again = await world.bot('alice', { delayTicks: 5 });
    expect(again.self()).toMatchObject({ x: alice.self().x, y: alice.self().y });

    again.close();
    const connected = () => world.server.players().some((p) => p.online);
    await world.advance({ ticks: 4 });
    expect(connected()).toBe(true);
    await world.advance({ ticks: 1 });
    expect(connected()).toBe(false);
  });

  scenario('a delay is a whole number of ticks', async (t) => {
    const world = await t.startGame(asciiGame(ROWS));
    for (const delayTicks of [-1, 1.5]) await expect(world.bot('alice', { delayTicks })).rejects.toThrow('delayTicks');
  });

  it('connectBot takes a delay in milliseconds', async () => {
    const host = await startHost({
      server: new GameServer({ project: projectOf(asciiGame(ROWS)) }),
      gameDir: mkdtempSync(join(tmpdir(), 'tw-delay-')),
      port: 0,
      mode: 'dev',
    });
    try {
      await expect(connectBot(host.url, { name: 'slow', delayMs: -5 })).rejects.toThrow('delayMs');
      const bot = await connectBot(host.url, { name: 'slow', delayMs: 100 });
      const start = performance.now();
      expect(await bot.intent('core:step', { dir: 'east' })).toEqual({ ok: true });
      // Timers may fire a moment early.
      expect(performance.now() - start).toBeGreaterThan(195);
      bot.close();
    } finally {
      await host.close();
    }
  });
});
