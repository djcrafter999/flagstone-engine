import { combat } from '@flagstone-engine/combat';
import { inventory } from '@flagstone-engine/inventory';
import { GroundItem } from '@flagstone-engine/inventory/shared';
import type { EntityId } from '@flagstone-engine/schema';
import { loadGame, worldSync } from '@flagstone-engine/server';
import { defineScript, MovedEvent, Position } from '@flagstone-engine/sim';
import { stats } from '@flagstone-engine/stats';
import { LeveledUp } from '@flagstone-engine/stats/shared';
import { asciiGame, specSource, startGame } from '@flagstone-engine/testkit';
import { describe, expect, it } from 'vitest';
import { npc } from '../src/server.ts';
import { NpcKilled, NpcTag } from '../src/shared.ts';

// Player starts at (1,1). The rat spawner sits at (12,5), far from the start.
const ROOM = [
  '################',
  '#..............#',
  '#..............#',
  '#..............#',
  '#..............#',
  '#..............#',
  '#..............#',
  '################',
];
const files = (npcExtra: Record<string, unknown> = {}, spawner: Record<string, unknown> = {}) => ({
  'content/sprites/rat.sprite.json': {
    image: 'hero.png',
    frameWidth: 16,
    frameHeight: 16,
    animations: { idle: { frames: [0], ms: 100 } },
  },
  'content/npcs/rat.json': {
    name: 'Rat',
    sprite: 'test:rat',
    xp: 25,
    loot: 'test:rat',
    onDeath: 'test:died',
    ...npcExtra,
  },
  'content/items/tail.json': { name: 'Rat tail', stackable: true },
  'content/loot_tables/rat.json': { rolls: 0, entries: [], always: [{ item: 'test:tail', chance: 1 }] },
  'content/maps/map/entities.json': [
    { id: 'rats', type: 'npc_spawner', x: 12, y: 5, props: { npc: 'test:rat', respawnMs: 2000, ...spawner } },
  ],
});
const deaths: unknown[] = [];
const died = defineScript<{ npc: number; killer: number | null }>('test:died', (_ctx, a) => deaths.push(a.killer));
const seen: number[] = [];
const pair = defineScript<{ npc: number }>('test:pair', (ctx) => {
  seen.push(ctx.use('npc').list(ctx.instance).length);
});
const thoughts: string[] = [];
const think = defineScript<{ npc: number; state: string }>('test:think', (_ctx, a) => {
  thoughts.push(a.state);
});

async function game(modules: unknown[], f: Record<string, unknown> = files(), maps = {}) {
  const world = await startGame(asciiGame(ROOM, { config: { modules, server: { lingerMs: 0 } }, files: f, maps }), {
    scripts: [died, think, pair],
  });
  const instance = world.server.world.instances.list().find((i) => i.mapId === 'test:map');
  if (instance === undefined) throw new Error('no instance');
  return { world, instance, api: world.server.modules.use('npc') };
}
const ALL = (cfg: Record<string, unknown> = {}) => [
  [stats, {}],
  [inventory, {}],
  [combat, { swingMs: 500, damage: () => 20 }],
  [npc, { thinkMs: 100, corpseMs: 500, ...cfg }],
];

describe('npc module', () => {
  it('warns about a bonus or attribute that stats does not know, and still loads the game', () => {
    const check = (modules: unknown[], rat: Record<string, unknown>) => {
      const { project, problems } = loadGame(specSource(asciiGame(ROOM, { config: { modules }, files: files(rat) })));
      expect(project).not.toBeNull();
      return problems.filter((p) => p.code === 'TW1080');
    };
    const rat = { bonus: { health: 40, attack: 3 }, attributes: { strength: 9, attack: 2 } };
    const found = check(ALL(), rat);
    expect(found).toMatchObject([
      { severity: 'warning', file: 'content/npcs/rat.json', path: '/bonus/attack' },
      { severity: 'warning', file: 'content/npcs/rat.json', path: '/attributes/attack' },
    ]);
    expect(found[0]?.line).toBeGreaterThan(1);
    expect(found[0]?.fix).toContain('health');
    // Names come from the game's own stats config, and without stats nothing reads them.
    const own = [
      stats,
      { attributes: ['strength', 'attack'], resources: { health: { base: 10 }, attack: { base: 1 } } },
    ];
    expect(check([own, [npc, {}]], rat)).toEqual([]);
    expect(check([[npc, {}]], rat)).toEqual([]);
  });

  it('starts when a spawner NPC placed at boot has an onSpawn script that uses the npc API (flagstone-engine#19)', async () => {
    seen.length = 0;
    const { instance, api } = await game([[npc, { thinkMs: 100 }]], files({ onSpawn: 'test:pair' }, { count: 2 }));
    expect(api.list(instance)).toHaveLength(2);
    // Both scripts ran once every module was set up, so both see both NPCs.
    expect(seen).toEqual([2, 2]);
  });

  it('follows live spawner changes: added, changed and removed spawners spawn and despawn', async () => {
    const { world, instance, api } = await game([[npc, { thinkMs: 100 }]], files({}, { count: 1, radius: 0 }));
    expect(api.list(instance)).toHaveLength(1);
    const map = world.server.project.maps.get('test:map');
    if (map === undefined) throw new Error('no map');
    const sync = (next: typeof map.entities) => {
      const before = map.entities;
      map.entities = next;
      worldSync.placed(world.server, map.id, before);
    };
    const rats = map.entities[0];
    if (rats === undefined) throw new Error('no spawner');
    sync([...map.entities, { ...rats, id: 'more', x: 3, y: 3, props: { ...rats.props, count: 2 } }]);
    expect(api.list(instance)).toHaveLength(3);
    sync(map.entities.map((e) => (e.id === 'more' ? { ...e, props: { ...e.props, count: 1 } } : e)));
    expect(api.list(instance)).toHaveLength(2);
    sync(map.entities.filter((e) => e.id !== 'rats'));
    expect(api.list(instance)).toHaveLength(1);
    expect(world.server.modules.contentUsers('npcs', 'test:rat')).toEqual(['1 living NPC(s)']);
    world.close();
  });

  it('fills every instance of the spawner map, and forgets the NPCs of a released one', async () => {
    const { world, instance, api } = await game([[npc, { thinkMs: 100 }]], files({}, { count: 2, radius: 0 }));
    const other = world.server.world.instances.ensure(instance.mapId, 'dungeon-1');
    if (other === undefined) throw new Error('no instance');
    expect(api.list(other)).toHaveLength(2);
    expect(api.list(instance)).toHaveLength(2);
    expect(world.server.modules.contentUsers('npcs', 'test:rat')).toEqual(['4 living NPC(s)']);
    expect(world.server.world.instances.release(instance.mapId, 'dungeon-1')).toBe(true);
    expect(world.server.modules.contentUsers('npcs', 'test:rat')).toEqual(['2 living NPC(s)']);
    world.close();
  });

  it('spawns from spawners and wanders near home without other modules', async () => {
    const { world, instance, api } = await game(
      [[npc, { thinkMs: 100 }]],
      files({ behaviour: { wander: 2, wanderChance: 1 } }, { count: 2, radius: 1 }),
    );
    const rats = api.list(instance);
    expect(rats).toHaveLength(2);
    expect(instance.entities.get(rats[0] as EntityId, NpcTag)).toEqual({ id: 'test:rat', hostile: true });
    const seen = new Set<string>();
    for (let i = 0; i < 20; i++) {
      await world.advance({ ms: 300 });
      const p = instance.entities.get(rats[0] as EntityId, Position);
      if (p === undefined) throw new Error('rat gone');
      seen.add(`${p.x},${p.y}`);
      expect(Math.abs(p.x - 12)).toBeLessThanOrEqual(3);
      expect(Math.abs(p.y - 5)).toBeLessThanOrEqual(3);
    }
    expect(seen.size).toBeGreaterThan(1);
    world.close();
  });

  it('never wanders onto or through a portal, so it stays on its map', async () => {
    const f: Record<string, unknown> = files({ behaviour: { wander: 2, wanderChance: 1 } }, { count: 1, radius: 0 });
    // A wall of portals east of the rat's home: every tile east of x=12 lies beyond one.
    f['content/maps/map/entities.json'] = [
      {
        id: 'rats',
        type: 'npc_spawner',
        x: 12,
        y: 5,
        props: { npc: 'test:rat', respawnMs: 2000, count: 1, radius: 0 },
      },
      ...[1, 2, 3, 4, 5, 6].map((y) => ({
        id: `door${y}`,
        type: 'portal',
        x: 13,
        y,
        props: { to: { map: 'test:cave', x: 1, y: 1 } },
      })),
    ];
    const { world, instance, api } = await game([[npc, { thinkMs: 100 }]], f, {
      cave: { rows: ['#####', '#...#', '#####'] },
    });
    const rat = api.list(instance)[0] as EntityId;
    for (let i = 0; i < 300; i++) {
      await world.advance({ ms: 200 });
      expect(instance.entities.get(rat, Position)?.x).toBeLessThan(13);
    }
    expect(world.server.world.instanceOf(rat)?.mapId).toBe('test:map');
    world.close();
  });

  for (const seed of [1, 2, 3, 4, 5])
    it(`seed ${seed}: crowded wanderers re-planned around each other stay off a portal (flagstone-engine#7)`, async () => {
      const f: Record<string, unknown> = files({ behaviour: { wander: 2, wanderChance: 1 } }, { count: 0 });
      f['content/maps/map/entities.json'] = [
        { id: 'door', type: 'portal', x: 12, y: 6, props: { to: { map: 'test:cave', x: 1, y: 1 } } },
      ];
      const world = await startGame(
        asciiGame(ROOM, {
          config: { modules: [[npc, { thinkMs: 100 }]], server: { lingerMs: 0 } },
          files: f,
          maps: { cave: { rows: ['######', '#....#', '#....#', '######'] } },
        }),
        { scripts: [died, think], seed },
      );
      const instance = world.server.world.instances.list().find((i) => i.mapId === 'test:map');
      if (instance === undefined) throw new Error('no instance');
      const api = world.server.modules.use('npc');
      const rats = [0, 1, 2, 3, 4, 5].map(() => api.spawn(instance, 'test:rat', { x: 12, y: 5, floor: 0 }));
      for (let s = 0; s < 300; s++) {
        await world.advance({ seconds: 1 });
        expect(
          rats.map((id) => world.server.world.instanceOf(id as EntityId)?.mapId),
          `after ${s} s`,
        ).toEqual(rats.map(() => 'test:map'));
      }
      world.close();
    });

  it('never spawns an NPC on a portal, even when the tiles around it are taken (flagstone-engine#7)', async () => {
    const f: Record<string, unknown> = files({}, { count: 0 });
    f['content/maps/map/entities.json'] = [
      { id: 'door', type: 'portal', x: 12, y: 6, props: { to: { map: 'test:cave', x: 1, y: 1 } } },
    ];
    const { world, instance, api } = await game([[npc, { thinkMs: 100 }]], f, {
      cave: { rows: ['#####', '#...#', '#####'] },
    });
    const ids = [0, 1, 2, 3, 4, 5].map(() => api.spawn(instance, 'test:rat', { x: 12, y: 6, floor: 0 }));
    for (const id of ids) {
      const p = instance.entities.get(id as EntityId, Position);
      expect(p === undefined ? undefined : `${p.x},${p.y}`).not.toBe('12,6');
    }
    world.close();
  });

  it('aggroes on players in range, fights, and gives XP and owned loot on death', async () => {
    deaths.length = 0;
    const { world, instance, api } = await game(
      ALL(),
      files({ behaviour: { aggroRadius: 3 }, bonus: { health: -20 } }),
    );
    const s = world.server.modules.use('stats');
    const c = world.server.modules.use('combat');
    const inv = world.server.modules.use('inventory');
    const bot = await world.bot('ada');
    const me = bot.self().id as EntityId;
    const rat = api.list(instance)[0] as EntityId;
    await world.advance({ ms: 300 });
    expect(c.target(rat)).toBeNull();
    await bot.moveTo(10, 5);
    await world.advance({ ms: 300 });
    expect(c.target(rat)).toBe(me);
    expect(api.state(rat)).toBe('chase');
    const killed: unknown[] = [];
    instance.events.on(NpcKilled, (k) => killed.push(k));
    await bot.intent('combat:target', { entity: rat });
    let pos = instance.entities.get(rat, Position);
    for (let i = 0; i < 20 && killed.length === 0; i++) {
      pos = instance.entities.get(rat, Position);
      await world.advance({ ms: 100 });
    }
    expect(killed).toEqual([{ entity: rat, npc: 'test:rat', killer: me, attackers: [me] }]);
    expect(deaths).toEqual([me]);
    expect(s.level(me)).toBe(1);
    expect(bot.events().some((e) => e.name === 'stats:xpGained')).toBe(true);
    if (pos === undefined) throw new Error('no corpse');
    await bot.moveTo(pos.x, pos.y);
    await world.advance({ ms: 200 });
    const tail = instance.entities.with(GroundItem)[0];
    expect(await bot.intent('inventory:pickUp', { entity: tail })).toMatchObject({ ok: true });
    expect(inv.count(me, 'test:tail')).toBe(1);
    // The corpse goes away, and the spawner brings a fresh rat back.
    await world.advance({ ms: 600 });
    expect(api.list(instance)).toHaveLength(0);
    await world.advance({ seconds: 2 });
    expect(api.list(instance)).toHaveLength(1);
    world.close();
  });

  it('does not replace dead NPCs with respawn: false, but each new copy of the map has them', async () => {
    const { world, instance, api } = await game(ALL(), files({}, { respawn: false }));
    const c = world.server.modules.use('combat');
    c.damage(null, api.list(instance)[0] as EntityId, 1000);
    expect(api.list(instance)).toHaveLength(0);
    await world.advance({ seconds: 10 });
    expect(api.list(instance)).toHaveLength(0);
    expect(instance.entities.with(NpcTag)).toHaveLength(0);
    const copy = world.server.world.instances.create(instance.mapId, 'copy');
    expect(api.list(copy)).toHaveLength(1);
    // Despawned, not killed: not replaced either.
    api.despawn(api.list(copy)[0] as EntityId);
    await world.advance({ seconds: 10 });
    expect(api.list(copy)).toHaveLength(0);
    world.close();
  });

  it("keeps a corpse as long as the NPC's own corpseMs says, and replaces it when it is gone", async () => {
    const { world, instance, api } = await game(ALL(), files({ corpseMs: 4000 }));
    const c = world.server.modules.use('combat');
    c.damage(null, api.list(instance)[0] as EntityId, 1000);
    // The config says 500 ms, and the spawner replaces after 2 s: the corpse outlasts both.
    await world.advance({ ms: 3800 });
    expect(instance.entities.with(NpcTag)).toHaveLength(1);
    expect(api.list(instance)).toHaveLength(0);
    await world.advance({ ms: 500 });
    expect(api.list(instance)).toHaveLength(1);
    expect(instance.entities.with(NpcTag)).toHaveLength(1);
    world.close();
  });

  it('spawns an NPC at a given level, without a level-up', async () => {
    const { world, instance, api } = await game(ALL(), files({ level: 2, attributes: { agility: 3 } }));
    const s = world.server.modules.use('stats');
    const ups: unknown[] = [];
    instance.events.on(LeveledUp, (e) => ups.push(e));
    const at = { x: 3, y: 3, floor: 0 };
    const usual = api.spawn(instance, 'test:rat', at) as EntityId;
    const strong = api.spawn(instance, 'test:rat', at, { level: 6 }) as EntityId;
    await world.advance({ ticks: 1 });
    expect([s.level(usual), s.level(strong)]).toEqual([2, 6]);
    // Defaults: 10 health per level, and 4 for each point of stamina, one per level.
    const health = (id: EntityId) => s.resource(id, 'health') ?? { current: 0, max: 0 };
    expect(health(strong).max - health(usual).max).toBe(4 * (10 + 4));
    expect(health(strong).current).toBe(health(strong).max);
    expect(s.value(strong, 'agility')).toBe(3);
    expect(ups).toEqual([]);
    world.close();
  });

  it('gives up a chase past its leash, walks home and heals', async () => {
    const { world, instance, api } = await game(
      ALL(),
      files({ behaviour: { aggroRadius: 4, leash: 3 }, speedMs: 200 }),
    );
    const s = world.server.modules.use('stats');
    const bot = await world.bot('ada');
    const rat = api.list(instance)[0] as EntityId;
    s.change(rat, 'health', -10);
    await bot.moveTo(9, 5);
    await world.advance({ ms: 300 });
    expect(api.state(rat)).toBe('chase');
    // Run far west; the rat follows until it is too far from home.
    await bot.moveTo(1, 1);
    await world.advance({ seconds: 6 });
    const p = instance.entities.get(rat, Position);
    expect(p === undefined ? null : Math.max(Math.abs(p.x - 12), Math.abs(p.y - 5))).toBeLessThanOrEqual(1);
    expect(['idle', 'return']).toContain(api.state(rat));
    expect(s.resource(rat, 'health')).toEqual({ current: 60, max: 60 });
    world.close();
  });

  it('runs onThink on every think with the current state, also in a fight', async () => {
    thoughts.length = 0;
    const { world, instance, api } = await game(
      ALL(),
      files({ onThink: 'test:think', behaviour: { aggroRadius: 4, leash: 3, fleeAt: 0 }, speedMs: 200 }),
    );
    const bot = await world.bot('ada');
    const rat = api.list(instance)[0] as EntityId;
    await world.advance({ ms: 300 });
    expect(thoughts).toContain('idle');
    await bot.moveTo(9, 5);
    await world.advance({ ms: 300 });
    expect(api.state(rat)).toBe('chase');
    expect(thoughts.at(-1)).toBe('chase');
    await bot.moveTo(1, 1);
    await world.advance({ seconds: 6 });
    expect(thoughts).toContain('return');
    world.close();
  });

  it('leaves peaceful NPCs alone and refuses non-attackable ones', async () => {
    const { world, instance, api } = await game(ALL({ factions: {} }), files({ attackable: false }));
    const bot = await world.bot('ada');
    const rat = api.list(instance)[0] as EntityId;
    expect(instance.entities.get(rat, NpcTag)?.hostile).toBe(false);
    expect(await bot.intent('combat:target', { entity: rat })).toMatchObject({ ok: false });
    const admin = { accountId: null, name: 'console', role: 'admin' } as const;
    expect(world.server.runCommand('npc:spawn test:rat 3 3', admin)).toMatchObject({ ok: true });
    expect(api.list(instance)).toHaveLength(2);
    world.close();
  });

  // A bridge, 6 long, between two banks. NPCs walk over it both ways, on a loop.
  const bridge = async (rows: readonly number[], count: number) => {
    const map = Array.from({ length: 15 }, (_, y) =>
      Array.from({ length: 60 }, (_, x) =>
        x === 0 || y === 0 || x === 59 || y === 14 || (x >= 28 && x <= 33 && !rows.includes(y)) ? '#' : '.',
      ).join(''),
    );
    const patrol = [
      { x: 20, y: 7 },
      { x: 40, y: 7 },
      { x: 55, y: 7 },
    ];
    const world = await startGame(
      asciiGame(map, {
        config: { modules: [[npc, {}]], server: { lingerMs: 0 } },
        files: {
          'content/sprites/rat.sprite.json': files()['content/sprites/rat.sprite.json'],
          'content/npcs/porter.json': { name: 'Porter', sprite: 'test:rat', behaviour: { patrol, leash: 100 } },
        },
      }),
    );
    const instance = world.instance();
    if (instance === undefined) throw new Error('no instance');
    const api = world.server.modules.use('npc');
    const porters = Array.from({ length: count }, (_, i) =>
      api.spawn(instance, 'test:porter' as never, { x: 5 + (i % 5), y: 5 + Math.floor(i / 5), floor: 0 }),
    );
    const crossed = new Map<number, number>();
    world.server.world.onEvent(MovedEvent, (_i, e) => {
      if (e.x === 31) crossed.set(e.entity, (crossed.get(e.entity) ?? 0) + 1);
    });
    return { world, instance, crossings: () => porters.map((p) => crossed.get(p ?? 0) ?? 0) };
  };

  it.each([
    ['one tile', [7]],
    ['two tiles', [7, 8]],
  ])('a column of NPCs crosses a bridge %s wide both ways without jamming', async (_width, rows) => {
    const { world, crossings } = await bridge(rows, 20);
    await world.advance({ seconds: 120 });
    const before = crossings();
    await world.advance({ seconds: 120 });
    // Everyone still crosses, after the two directions have met many times.
    for (const [i, n] of crossings().entries()) expect(n - (before[i] ?? 0)).toBeGreaterThanOrEqual(2);
    world.close();
  });

  it('never walks through a player, who can hold a bridge', async () => {
    const { world, instance, crossings } = await bridge([7], 5);
    const ada = await world.bot('ada');
    instance.requestTransfer(ada.self().id as EntityId, { map: instance.mapId, x: 30, y: 7, floor: 0 });
    await world.advance({ seconds: 60 });
    expect(ada.self()).toMatchObject({ x: 30, y: 7 });
    expect(crossings()).toEqual([0, 0, 0, 0, 0]);
    world.close();
  });

  it('goes on past a patrol point where somebody stands', async () => {
    const { world, instance, crossings } = await bridge([7, 8], 5);
    const ada = await world.bot('ada');
    instance.requestTransfer(ada.self().id as EntityId, { map: instance.mapId, x: 40, y: 7, floor: 0 });
    await world.advance({ seconds: 90 });
    expect(ada.self()).toMatchObject({ x: 40, y: 7 });
    for (const n of crossings()) expect(n).toBeGreaterThanOrEqual(2);
    world.close();
  });
});
