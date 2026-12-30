import { describe, expect } from 'vitest';
import { asciiGame, scenario } from '../src/index.ts';

/** A house: ground floor with stairs up at (3,2); an upper room with stairs down at (3,2). */
const GROUND = ['##########', '#........#', '#........#', '#........#', '##########'];
const UPPER = ['          ', ' ....     ', ' ....     ', ' ....     ', '          '];
const HOUSE = {
  floors: { 1: UPPER },
  entities: [
    { id: 'up', type: 'stairs', x: 3, y: 2, props: { to: { floor: 1, x: 2, y: 2 } } },
    { id: 'down', type: 'stairs', x: 3, y: 2, floor: 1, props: { to: { floor: 0, x: 4, y: 2 } } },
    { id: 'to_cave', type: 'portal', x: 8, y: 3, props: { to: { map: 'test:cave', x: 2, y: 1 } } },
  ],
  maps: { cave: { rows: ['#####', '#...#', '#####'] } },
};

describe('floors and portals', () => {
  scenario('a bot walks upstairs; an observer on the ground floor stops receiving its updates', async (t) => {
    const world = await t.startGame(asciiGame(GROUND, HOUSE));
    const [a, b] = await world.bots('alice', 'bob');
    if (a === undefined || b === undefined) throw new Error('bots missing');
    const aliceId = a.self().id;
    await b.waitFor(() => b.see(aliceId) !== undefined);

    expect(await a.moveTo(3, 1, 1)).toEqual({ ok: true });
    expect(a.self()).toMatchObject({ x: 3, y: 1, floor: 1 });
    // Bob, on the ground floor, was told alice left, and hears nothing more of her.
    await b.waitFor(() => b.see(aliceId) === undefined, { what: 'alice leaving bob’s view' });
    const leftAt = b.received.findIndex((m) => m.t === 'delta' && m.leave.includes(aliceId));
    expect(leftAt).toBeGreaterThanOrEqual(0);
    expect(await a.moveTo(4, 3, 1)).toEqual({ ok: true });
    const later = b.received.slice(leftAt + 1);
    const mentions = later.filter((m) => m.t === 'delta' && [...m.enter, ...m.update].some((e) => e.id === aliceId));
    expect(mentions).toEqual([]);
    // Alice, upstairs, does not see bob either.
    expect(a.see(b.self().id)).toBeUndefined();

    // Coming back down makes her visible again.
    expect(await a.moveTo(6, 3, 0)).toEqual({ ok: true });
    await b.waitFor(() => b.see(aliceId)?.floor === 0);
    expect(b.see(aliceId)).toMatchObject({ x: 6, y: 3, floor: 0 });
  });

  scenario('a bot takes the portal and arrives on the cave map; the other bot receives leave', async (t) => {
    const world = await t.startGame(asciiGame(GROUND, HOUSE));
    const [a, b] = await world.bots('alice', 'bob');
    if (a === undefined || b === undefined) throw new Error('bots missing');
    const aliceId = a.self().id;
    await b.waitFor(() => b.see(aliceId) !== undefined);

    await a.intent('core:moveTo', { x: 8, y: 3, floor: 0 });
    await a.waitFor(() => a.mapId() === 'test:cave', { what: 'arrival in the cave', timeoutTicks: 400 });
    expect(a.self()).toMatchObject({ id: aliceId, x: 2, y: 1, floor: 0 });
    expect(a.entities().map((e) => e.id)).toEqual([aliceId]);

    await b.waitFor(() => b.see(aliceId) === undefined);
    expect(b.received.some((m) => m.t === 'delta' && m.leave.includes(aliceId))).toBe(true);
    expect(world.server.players().find((p) => p.name === 'alice')?.mapId).toBe('test:cave');

    // Alice can walk in the cave.
    expect(await a.step('east')).toEqual({ ok: true });
    expect(a.self()).toMatchObject({ x: 3, y: 1 });
  });
});
