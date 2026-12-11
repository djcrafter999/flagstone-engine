import { describe, expect, it } from 'vitest';
import { createWorld, Transient } from '../src/index.ts';
import { asciiGame, ROOM, START_MAP } from './fixture.ts';

describe('transient entities', () => {
  it('are removed by themselves when their lifetime ends', () => {
    const world = createWorld({ project: asciiGame(ROOM), seed: 1 });
    const instance = world.instance(START_MAP);
    if (instance === undefined) throw new Error('no instance');
    const id = instance.spawnTransient(500);
    const lifetime = world.ticksFor(500);
    expect(instance.entities.get(id, Transient)).toBeDefined();
    for (let i = 0; i < lifetime - 1; i++) world.step();
    expect(instance.entities.exists(id)).toBe(true);
    world.step();
    expect(instance.entities.exists(id)).toBe(false);
  });

  it('runs scheduled callbacks on the instance tick', () => {
    const world = createWorld({ project: asciiGame(ROOM), seed: 1 });
    const instance = world.instance(START_MAP);
    if (instance === undefined) throw new Error('no instance');
    const ticks: number[] = [];
    const task = instance.scheduler.every(1000 / world.tickRate, () => ticks.push(instance.tick));
    for (let i = 0; i < 3; i++) world.step();
    instance.scheduler.cancel(task);
    world.step();
    expect(ticks).toEqual([1, 2, 3]);
  });
});
