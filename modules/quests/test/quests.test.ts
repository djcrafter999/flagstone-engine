import { combat } from '@flagstone-engine/combat';
import { flags } from '@flagstone-engine/flags';
import { inventory } from '@flagstone-engine/inventory';
import { npc } from '@flagstone-engine/npc';
import type { EntityId } from '@flagstone-engine/schema';
import { defineScript } from '@flagstone-engine/sim';
import { stats } from '@flagstone-engine/stats';
import { asciiGame, startGame } from '@flagstone-engine/testkit';
import { describe, expect, it } from 'vitest';
import { quests } from '../src/server.ts';
import { ObjectiveSchema } from '../src/shared.ts';

// Player starts at (1,1); a rat spawner sits at (10,4).
const ROOM = [
  '##############',
  '#............#',
  '#............#',
  '#............#',
  '#............#',
  '#............#',
  '##############',
];
const ADMIN = { accountId: null, name: 'console', role: 'admin' } as const;

const files = (extra: Record<string, unknown> = {}) => ({
  'content/sprites/rat.sprite.json': {
    image: 'hero.png',
    frameWidth: 16,
    frameHeight: 16,
    animations: { idle: { frames: [0], ms: 100 } },
  },
  'content/npcs/rat.json': { name: 'Rat', sprite: 'test:rat', attackable: true },
  'content/npcs/elder.json': { name: 'Elder', sprite: 'test:rat', attackable: false, faction: 'town' },
  'content/items/tail.json': { name: 'Rat tail', stackable: true },
  'content/items/potion.json': { name: 'Potion', stackable: true },
  'content/maps/map/entities.json': [
    { id: 'rats', type: 'npc_spawner', x: 10, y: 4, props: { npc: 'test:rat', count: 3, radius: 1 } },
  ],
  'content/quests/rats.json': {
    name: 'Rat trouble',
    description: 'The elder wants the rats gone.',
    stages: [
      { text: 'Hunt rats', objectives: [{ kill: 'test:rat', count: 2 }] },
      {
        text: 'Bring tails',
        objectives: [{ collect: 'test:tail', count: 3 }, { talk: 'test:elder' }],
      },
    ],
    rewards: { xp: 50, currency: 10, items: [{ item: 'test:potion', count: 2 }], flags: { 'elder.friend': 1 } },
    onComplete: 'test:thanks',
  },
  'content/quests/walk.json': {
    name: 'A walk',
    stages: [{ objectives: [{ reach: { map: 'test:map', x: 6, y: 3, radius: 0 } }, { flag: 'walk.count', count: 2 }] }],
    requires: { quests: ['test:rats'] },
    autoComplete: true,
    repeatable: true,
    rewards: { currency: 1 },
  },
  'content/quests/odd.json': {
    name: 'Odd job',
    stages: [{ objectives: [{ custom: 'odd', count: 2, text: 'Do odd things' }] }],
    requires: { level: 3 },
  },
  ...extra,
});
const thanked: unknown[] = [];
const thanks = defineScript<{ entity: number; quest: string }>('test:thanks', (_ctx, a) => thanked.push(a));

const ALL = [
  [stats, {}],
  [flags, {}],
  [inventory, {}],
  [combat, {}],
  [npc, { factions: { monsters: { hostileTo: [] }, town: {} } }],
  [quests, {}],
];

async function game(modules: unknown[] = ALL, f: Record<string, unknown> = files()) {
  const world = await startGame(asciiGame(ROOM, { config: { modules, server: { lingerMs: 0 } }, files: f }), {
    scripts: [thanks],
  });
  const instance = world.instance();
  if (instance === undefined) throw new Error('no instance');
  return { world, instance, api: world.server.modules.use('quests') };
}

describe('quests module', () => {
  it('takes a reach objective on a floor below 0 (flagstone-engine#21)', () => {
    expect(ObjectiveSchema.safeParse({ reach: { map: 'test:map', x: 5, y: 5, floor: -2 } }).success).toBe(true);
  });

  it('runs a kill-then-collect quest through its stages, turn-in and rewards', async () => {
    thanked.length = 0;
    const { world, instance, api } = await game();
    const bot = await world.bot('ada');
    const me = bot.self().id as EntityId;
    const inv = world.server.modules.use('inventory');
    const c = world.server.modules.use('combat');
    const n = world.server.modules.use('npc');
    expect(api.state(me, 'test:rats')).toBe('none');
    expect(api.start(me, 'test:rats')).toEqual({ ok: true });
    expect(api.start(me, 'test:rats')).toEqual({ ok: false, code: 'active' });
    expect(api.objectives(me, 'test:rats')).toEqual([{ text: 'Kill Rat', current: 0, needed: 2, done: false }]);

    // Two kills move the quest to its second stage.
    for (const rat of n.list(instance).slice(0, 2)) c.damage(me, rat, 10_000);
    await world.advance({ ticks: 1 });
    expect(api.objectives(me, 'test:rats').map((o) => [o.text, o.current, o.needed])).toEqual([
      ['Collect Rat tail', 0, 3],
      ['Talk to Elder', 0, 1],
    ]);
    inv.give(me, 'test:tail', 2);
    expect(api.objectives(me, 'test:rats')[0]?.current).toBe(2);
    api.progress(me, 'talk', 'test:elder');
    expect(api.state(me, 'test:rats')).toBe('active');
    expect(api.complete(me, 'test:rats')).toEqual({ ok: false, code: 'not_ready' });
    inv.give(me, 'test:tail', 2);
    expect(api.state(me, 'test:rats')).toBe('ready');
    expect(bot.events().length).toBeGreaterThan(0);

    expect(api.complete(me, 'test:rats')).toEqual({ ok: true });
    expect(api.state(me, 'test:rats')).toBe('done');
    expect(inv.count(me, 'test:tail')).toBe(1);
    expect(inv.count(me, 'test:potion')).toBe(2);
    expect(inv.currency(me)).toBe(10);
    expect(world.server.modules.use('stats').resource(me, 'health')).toBeDefined();
    expect(world.server.modules.use('flags').get(me, 'elder.friend')).toBe(1);
    expect(thanked).toEqual([{ entity: me, quest: 'test:rats' }]);
    expect(api.start(me, 'test:rats')).toEqual({ ok: false, code: 'done' });
    await world.advance({ ticks: 1 });
    const names = bot.events().map((e) => e.name);
    expect(names).toContain('quests:ready');
    expect(names).toContain('quests:completed');
    world.close();
  });

  it('checks prerequisites, counts places and flags, auto-completes and repeats', async () => {
    const { world, api } = await game();
    const bot = await world.bot('ada');
    const me = bot.self().id as EntityId;
    const f = world.server.modules.use('flags');
    expect(api.canStart(me, 'test:walk')).toEqual({ ok: false, code: 'requires' });
    expect(api.canStart(me, 'test:odd')).toEqual({ ok: false, code: 'level' });
    expect(api.canStart(me, 'test:nope')).toEqual({ ok: false, code: 'unknown_quest' });
    expect(world.server.runCommand('quests:start ada test:rats', ADMIN)).toMatchObject({ ok: true });
    expect(api.state(me, 'test:rats')).toBe('active');
    expect(api.start(me, 'test:walk')).toEqual({ ok: false, code: 'requires' });
    expect(world.server.runCommand('quests:reset ada test:rats', ADMIN)).toMatchObject({ ok: true });
    expect(api.state(me, 'test:rats')).toBe('none');
    expect(f.all(me)).toEqual({});

    // Without the prerequisite: a place and a flag, then auto-complete.

    const quick = await game(ALL, files({ 'content/quests/walk.json': walkWithout() }));
    const b2 = await quick.world.bot('bob');
    const bob = b2.self().id as EntityId;
    const flags2 = quick.world.server.modules.use('flags');
    expect(quick.api.start(bob, 'test:walk')).toEqual({ ok: true });
    flags2.add(bob, 'walk.count', 2);
    expect(quick.api.state(bob, 'test:walk')).toBe('active');
    await b2.moveTo(6, 3);
    await quick.world.advance({ ms: 600 });
    // Auto-completed: done, rewarded, and repeatable.
    expect(quick.api.state(bob, 'test:walk')).toBe('done');
    expect(quick.world.server.modules.use('inventory').currency(bob)).toBe(1);
    expect(quick.api.start(bob, 'test:walk')).toEqual({ ok: true });
    expect(quick.api.abandon(bob, 'test:walk')).toEqual({ ok: true });
    expect(await b2.intent('quests:abandon', { quest: 'test:walk' })).toEqual({ ok: false, code: 'not_active' });
    expect(quick.api.log(bob)).toEqual({ active: [], done: { 'test:walk': 1 } });
    quick.world.close();
    world.close();
  });

  it('works alone with custom objectives, limits active quests, and survives a restart', async () => {
    const f = {
      'content/quests/odd.json': {
        name: 'Odd job',
        stages: [{ objectives: [{ custom: 'odd', count: 2, text: 'Do odd things' }] }],
      },
      'content/quests/other.json': { name: 'Other', stages: [{ objectives: [{ custom: 'x', text: 'X' }] }] },
    };
    const { world, api } = await game([[quests, { maxActive: 1 }]], f);
    const bot = await world.bot('ada');
    const me = bot.self().id as EntityId;
    expect(api.start(me, 'test:odd')).toEqual({ ok: true });
    expect(api.start(me, 'test:other')).toEqual({ ok: false, code: 'too_many' });
    api.progress(me, 'custom', 'odd');
    bot.close();
    await world.advance({ ticks: 1 });
    world.restart();
    const again = await world.bot('ada');
    const me2 = again.self().id as EntityId;
    const api2 = world.server.modules.use('quests');
    expect(api2.objectives(me2, 'test:odd')).toEqual([{ text: 'Do odd things', current: 1, needed: 2, done: false }]);
    api2.progress(me2, 'custom', 'odd');
    expect(api2.state(me2, 'test:odd')).toBe('ready');
    expect(world.server.runCommand('quests:show ada', ADMIN).output).toBe('test:odd (ready): Do odd things 2/2');
    expect(world.server.runCommand('quests:complete ada test:odd', ADMIN)).toMatchObject({ ok: true });
    expect(world.server.runCommand('quests:show ada', ADMIN).output).toBe('test:odd (done)');
    world.close();
  });
});

function walkWithout(): Record<string, unknown> {
  return {
    name: 'A walk',
    stages: [{ objectives: [{ reach: { map: 'test:map', x: 6, y: 3, radius: 0 } }, { flag: 'walk.count', count: 2 }] }],
    autoComplete: true,
    repeatable: true,
    rewards: { currency: 1 },
  };
}
