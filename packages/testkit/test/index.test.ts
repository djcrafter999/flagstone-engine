import { describe, expect, it } from 'vitest';
import { asciiGame, packageName, startGame } from '../src/index.ts';

describe('@flagstone-engine/testkit', () => {
  it('exports its package name', () => {
    expect(packageName).toBe('@flagstone-engine/testkit');
  });

  it('reports invalid games with codes', async () => {
    await expect(startGame(asciiGame(['#.#'], { config: { startMap: 'test:nope' } }))).rejects.toThrow(/TW1005/);
  });

  it('advances simulated time by ticks, ms and seconds', async () => {
    const world = await startGame(asciiGame(['#####', '#...#', '#####']));
    await world.advance({ ticks: 3 });
    await world.advance({ ms: 100 });
    await world.advance({ seconds: 1 });
    expect(world.tick).toBe(3 + 2 + 20);
    world.close();
  });

  it('keeps bots connected past the idle timeout', async () => {
    const world = await startGame(asciiGame(['#####', '#...#', '#####']));
    const bot = await world.bot('idler');
    await world.advance({ seconds: 90 });
    expect(bot.closedReason).toBeNull();
    world.close();
  });

  it('draws the map with bots on it', async () => {
    const world = await startGame(asciiGame(['#####', '#...#', '#####']));
    await world.bot('zed');
    expect(world.ascii()).toBe(['#####', '#z..#', '#####', 'z = #1 zed at (1, 1) facing south'].join('\n'));
    world.close();
  });
});
