import type { EntityId } from '@flagstone-engine/schema';
import { Movement } from '@flagstone-engine/sim';
import { describe, expect } from 'vitest';
import { asciiGame, scenario } from '../src/index.ts';

const ROWS = ['############', '#..........#', '#..####....#', '#..........#', '#......#...#', '############'];

describe('two bots in one room', () => {
  scenario('two bots see each other; A walks, B observes; walking into a wall is rejected', async (t) => {
    const world = await t.startGame(asciiGame(ROWS));
    const [a, b] = await world.bots('alice', 'bob');
    if (a === undefined || b === undefined) throw new Error('bots missing');

    const aliceId = a.self().id;
    await b.waitFor(() => b.see(aliceId) !== undefined);
    await a.waitFor(() => a.see(b.self().id) !== undefined);
    expect(b.see(aliceId)?.name).toBe('alice');
    expect(a.find('bob')?.id).toBe(b.self().id);

    // B records every position of A it observes.
    const seen: string[] = [];
    const record = () => {
      const p = b.see(aliceId);
      const key = p === undefined ? '' : `${p.x},${p.y}`;
      if (key !== '' && seen.at(-1) !== key) seen.push(key);
    };
    record();
    const walk = a.moveTo(9, 3);
    while (!(a.self().x === 9 && a.self().y === 3 && !a.self().moving)) {
      await world.nextTick();
      record();
    }
    expect(await walk).toEqual({ ok: true });
    await b.waitFor(() => b.see(aliceId)?.x === 9 && b.see(aliceId)?.y === 3);
    record();
    expect(seen.length).toBeGreaterThan(5);
    expect(seen.at(-1)).toBe('9,3');

    // (9, 4) is floor, (9, 5) is the outer wall.
    expect(await a.step('south')).toEqual({ ok: true });
    expect(await a.step('south')).toEqual({ ok: false, code: 'blocked' });
    expect(a.self()).toMatchObject({ x: 9, y: 4 });
    expect(b.see(aliceId)).toMatchObject({ x: 9, y: 4 });
  });

  scenario('two entities cannot occupy the same tile', async (t) => {
    const world = await t.startGame(asciiGame(ROWS, { config: { startPosition: { x: 5, y: 3 } } }));
    const [a, b] = await world.bots('alice', 'bob');
    if (a === undefined || b === undefined) throw new Error('bots missing');
    // Both asked for (5, 3); bob was placed on the nearest free tile.
    expect(a.self()).toMatchObject({ x: 5, y: 3 });
    expect(b.self()).toMatchObject({ x: 6, y: 3 });

    // Stepping onto an occupied tile is rejected.
    expect(await b.step('west')).toEqual({ ok: false, code: 'occupied' });
    // moveTo onto a tile someone stands on ends next to them.
    expect(await b.moveTo(5, 3)).toEqual({ ok: false, code: 'stopped' });

    // Both race for (5, 4) in the same tick: exactly one gets it.
    const [ra, rb] = await Promise.all([a.moveTo(5, 4), b.moveTo(5, 4)]);
    expect([ra.ok, rb.ok].filter(Boolean)).toHaveLength(1);
    await world.advance({ seconds: 2 });
    const positions = [a.self(), b.self()].map((e) => `${e.x},${e.y}`);
    expect(new Set(positions).size).toBe(2);
  });

  scenario('a bot walking behind a slow walker waits for it instead of giving up', async (t) => {
    const world = await t.startGame(
      asciiGame(['##########', '#........#', '##########'], { config: { startPosition: { x: 1, y: 1 } } }),
    );
    const [a, b] = await world.bots('alice', 'bob');
    if (a === undefined || b === undefined) throw new Error('bots missing');
    expect(b.self()).toMatchObject({ x: 2, y: 1 });
    const instance = world.server.world.instances.list()[0];
    const bob = b.self().id as EntityId;
    const mov = instance?.entities.get(bob, Movement);
    if (instance === undefined || mov === undefined) throw new Error('no movement');
    // 40 ticks a tile: longer than all of moveTo's retries together.
    instance.entities.set(bob, Movement, { ...mov, speedMs: 2000 });
    expect(await b.intent('core:moveTo', { x: 5, y: 1, floor: 0 })).toEqual({ ok: true });
    expect(await a.moveTo(4, 1)).toEqual({ ok: true });
  });

  scenario('determinism across the full stack: same seed and intents give the same hash', async (t) => {
    const run = async () => {
      const world = await t.startGame(asciiGame(ROWS), { seed: 99 });
      const [a, b] = await world.bots('alice', 'bob');
      if (a === undefined || b === undefined) throw new Error('bots missing');
      await Promise.all([a.moveTo(10, 4), b.moveTo(1, 4)]);
      await a.step('north');
      await world.advance({ ticks: 50 });
      return [world.tick, world.hash()];
    };
    expect(await run()).toEqual(await run());
  });
});
