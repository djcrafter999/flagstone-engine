import { chat } from '@flagstone-engine/chat';
import { parties } from '@flagstone-engine/parties';
import type { EntityId, MapId } from '@flagstone-engine/schema';
import { Name, Position } from '@flagstone-engine/sim';
import { asciiGame, startGame, type TestWorld } from '@flagstone-engine/testkit';
import { describe, expect, it } from 'vitest';
import { instances } from '../src/server.ts';

// Town: start at (1,1), a portal to the dungeon at (8,1). Dungeon: arrive at (2,1).
const TOWN = ['##########', '#........#', '#........#', '#........#', '#........#', '##########'];
const DUNGEON = ['#######', '#.....#', '#.....#', '#######'];
const PORTAL = { id: 'down', type: 'portal', x: 8, y: 1, props: { to: { map: 'test:dungeon', x: 2, y: 1 } } };
const DUNGEON_ID = 'test:dungeon' as MapId;

async function game(policy: string, config: Record<string, unknown> = {}) {
  return startGame(
    asciiGame(TOWN, {
      config: {
        modules: [
          [chat, {}],
          [parties, {}],
          [instances, config],
        ],
        server: { lingerMs: 0 },
        startPosition: { x: 1, y: 1 },
      },
      entities: [PORTAL],
      maps: { dungeon: { rows: DUNGEON, instancePolicy: policy } },
    }),
  );
}

const instanceOf = (world: TestWorld, entity: number): string | undefined =>
  world.server.world.instanceOf(entity as EntityId)?.key;

async function enterDungeon(bot: Awaited<ReturnType<TestWorld['bot']>>): Promise<void> {
  await bot.moveTo(7, 1);
  await bot.moveTo(8, 1); // 'stopped': the portal took it away
  await bot.waitFor(() => bot.mapId() === 'test:dungeon', { what: `${bot.name} in the dungeon` });
}

describe('M8 acceptance: instances', () => {
  it('two parties take the same dungeon portal and land in different instances', async () => {
    const world = await game('perParty');
    const [ada, bob, cy, dan] = await world.bots('ada', 'bob', 'cy', 'dan');
    if (ada === undefined || bob === undefined || cy === undefined || dan === undefined) throw new Error('no bots');
    const id = (b: typeof ada) => b.self().id;
    const [a, b, c, d] = [id(ada), id(bob), id(cy), id(dan)];
    await ada.intent('parties:invite', { name: 'bob' });
    await bob.intent('parties:answer', { entity: a, accept: true });
    await cy.intent('parties:invite', { name: 'dan' });
    await dan.intent('parties:answer', { entity: c, accept: true });

    // Spawned side by side near the start: the ones further east go first.
    for (const bot of [dan, bob, ada, cy]) await enterDungeon(bot);
    expect(instanceOf(world, a)).toMatch(/^test:dungeon#party-\d+$/);
    expect(instanceOf(world, b)).toBe(instanceOf(world, a));
    expect(instanceOf(world, d)).toBe(instanceOf(world, c));
    expect(instanceOf(world, c)).not.toBe(instanceOf(world, a));
    // Each party sees its own members only.
    expect(ada.find('bob')).toBeDefined();
    expect(ada.find('cy')).toBeUndefined();
    const api = world.server.modules.use('instances');
    expect(api.list().map((i) => [i.owner.split(':')[0], i.players])).toEqual([
      ['party', 2],
      ['party', 2],
    ]);
    world.close();
  });
});

describe('instances module', () => {
  it('a player without a party gets their own instance; perPlayer gives one per character', async () => {
    for (const policy of ['perParty', 'perPlayer']) {
      const world = await game(policy);
      const [ada, bob] = await world.bots('ada', 'bob');
      if (ada === undefined || bob === undefined) throw new Error('no bots');
      await enterDungeon(ada);
      await enterDungeon(bob);
      expect(instanceOf(world, ada.self().id)).toMatch(/^test:dungeon#player-\d+$/);
      expect(instanceOf(world, bob.self().id)).not.toBe(instanceOf(world, ada.self().id));
      world.close();
    }
  });

  it('releases an empty instance after emptyLifetimeMs; logging back in after that gives a fresh one', async () => {
    const world = await game('perPlayer', { emptyLifetimeMs: 2000 });
    let ada = await world.bot('ada');
    await enterDungeon(ada);
    const key = instanceOf(world, ada.self().id);
    const mine = world.server.world.instanceOf(ada.self().id as EntityId);
    if (mine === undefined || key === undefined) throw new Error('not in the dungeon');
    // Something left behind shows whether the instance is the same one.
    const marker = mine.entities.create();
    mine.entities.set(marker, Position, { x: 5, y: 2, floor: 0, facing: 'south' });

    // Back within the lifetime: the same instance.
    ada.close();
    await world.advance({ ms: 1000 });
    ada = await world.bot('ada');
    expect(ada.mapId()).toBe('test:dungeon');
    expect(instanceOf(world, ada.self().id)).toBe(key);
    expect(world.server.world.instance(DUNGEON_ID, key.split('#')[1])?.entities.exists(marker)).toBe(true);

    // Gone longer: released, and a fresh instance at the same place.
    ada.close();
    await world.advance({ ms: 3500 });
    expect(world.server.modules.use('instances').list()).toEqual([]);
    ada = await world.bot('ada');
    expect(ada.mapId()).toBe('test:dungeon');
    expect(ada.self()).toMatchObject({ x: 2, y: 1 });
    const fresh = world.server.world.instanceOf(ada.self().id as EntityId);
    expect(fresh?.key).toBe(key);
    expect(fresh?.entities.exists(marker)).toBe(false);
    world.close();
  });

  it('a private instance of a persistent map is saved when released and restored when its owner comes back', async () => {
    const world = await startGame(
      asciiGame(TOWN, {
        config: {
          modules: [[instances, { emptyLifetimeMs: 0 }]],
          server: { lingerMs: 0 },
          startPosition: { x: 1, y: 1 },
        },
        entities: [PORTAL],
        maps: { dungeon: { rows: DUNGEON, instancePolicy: 'perPlayer', persistence: { entities: true } } },
      }),
    );
    let ada = await world.bot('ada');
    await enterDungeon(ada);
    const home = world.server.world.instanceOf(ada.self().id as EntityId);
    if (home === undefined) throw new Error('not in the dungeon');
    const chest = home.entities.create();
    home.entities.set(chest, Position, { x: 5, y: 2, floor: 0, facing: 'south' });
    home.entities.set(chest, Name, { name: 'chest' });
    ada.close();
    await world.advance({ ms: 2000 });
    expect(world.server.world.instance(DUNGEON_ID, home.instanceKey)).toBeUndefined();
    ada = await world.bot('ada');
    const back = world.server.world.instanceOf(ada.self().id as EntityId);
    expect(back?.key).toBe(home.key);
    expect(back).not.toBe(home);
    expect(ada.find('chest')).toMatchObject({ x: 5, y: 2 });
    world.close();
  });

  it('maxInstances turns portals away; admins list and close instances', async () => {
    const world = await game('perPlayer', { maxInstances: 1 });
    const [ada, bob] = await world.bots('ada', 'bob');
    if (ada === undefined || bob === undefined) throw new Error('no bots');
    await enterDungeon(ada);
    await bob.moveTo(8, 1);
    await world.advance({ ticks: 3 });
    expect(bob.mapId()).toBe('test:map');
    expect(bob.heard().some((l) => l.text.includes('no room'))).toBe(true);

    const listed = world.command('instances:list');
    expect(listed.output).toMatch(/^test:dungeon#player-\d+ owner player:char:\d+, 1 player\(s\)$/);
    const key = instanceOf(world, ada.self().id) ?? '';
    expect(world.command(`instances:close test:dungeon shared`).ok).toBe(false);
    expect(world.command(`instances:close ${key.replace('#', ' ')}`).ok).toBe(true);
    await ada.waitFor(() => ada.mapId() === 'test:map', { what: 'ada back in town' });
    await world.advance({ ms: 1500 });
    expect(world.server.modules.use('instances').list()).toEqual([]);
    // Room again.
    await enterDungeon(bob);
    world.close();
  });

  it('without the module, the map runs shared; a misspelt policy is refused (TW1075)', async () => {
    const world = await startGame(
      asciiGame(TOWN, {
        config: { startPosition: { x: 1, y: 1 } },
        entities: [PORTAL],
        maps: { dungeon: { rows: DUNGEON, instancePolicy: 'perParty' } },
      }),
    );
    const ada = await world.bot('ada');
    await enterDungeon(ada);
    expect(instanceOf(world, ada.self().id)).toBe('test:dungeon#shared');
    world.close();
    await expect(
      startGame(
        asciiGame(TOWN, {
          config: { modules: [[instances, {}]] },
          maps: { dungeon: { rows: DUNGEON, instancePolicy: 'perPary' } },
        }),
      ),
    ).rejects.toThrow(/TW1075/);
  });
});
