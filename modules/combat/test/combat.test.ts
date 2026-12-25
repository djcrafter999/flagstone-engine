import type { EntityId } from '@flagstone-engine/schema';
import { Blocker, type MapInstance, Name, Position } from '@flagstone-engine/sim';
import { stats } from '@flagstone-engine/stats';
import { asciiGame, startGame } from '@flagstone-engine/testkit';
import { describe, expect, it } from 'vitest';
import { combat } from '../src/server.ts';
import { CombatState, Died, Hit } from '../src/shared.ts';

// Start at (1,1). A wall at (4,2) separates (3,2) from (5,2).
const ROOM = ['#########', '#.......#', '#...#...#', '#.......#', '#########'];

async function game(combatConfig: Record<string, unknown> = {}, statsConfig: Record<string, unknown> = {}) {
  const world = await startGame(
    asciiGame(ROOM, {
      config: {
        modules: [
          [stats, statsConfig],
          [combat, { swingMs: 500, damage: () => 10, ...combatConfig }],
        ],
        server: { lingerMs: 0 },
      },
    }),
  );
  const instance = world.server.world.instances.list()[0];
  if (instance === undefined) throw new Error('no instance');
  return { world, instance, s: world.server.modules.use('stats'), c: world.server.modules.use('combat') };
}

function dummy(instance: MapInstance, x: number, y: number, name = 'Dummy'): EntityId {
  const id = instance.entities.create();
  instance.entities.set(id, Position, { x, y, floor: 0, facing: 'south' });
  instance.entities.set(id, Name, { name });
  instance.entities.set(id, Blocker, { movement: true, sight: false });
  return id;
}

describe('combat', () => {
  it('auto-attacks a target in range on the swing timer until it dies', async () => {
    const { world, instance, s, c } = await game();
    const bot = await world.bot('ada');
    const me = bot.self().id as EntityId;
    const rat = dummy(instance, 2, 1, 'Rat');
    s.init(rat, { bonus: { health: -15 } });
    expect(s.resource(rat, 'health')).toEqual({ current: 45, max: 45 });
    const died: unknown[] = [];
    instance.events.on(Died, (d) => died.push(d));
    expect(await bot.intent('combat:target', { entity: rat })).toEqual({ ok: true });
    await world.advance({ ms: 1100 });
    expect(bot.events().filter((e) => e.name === Hit.name)).toHaveLength(3);
    expect(s.resource(rat, 'health')?.current).toBe(15);
    expect(c.inCombat(me)).toBe(true);
    expect(c.threat(rat)).toEqual([{ attacker: me, amount: 30 }]);
    await world.advance({ ms: 1200 });
    expect(died).toEqual([{ entity: rat, killer: me, attackers: [me], x: 2, y: 1, floor: 0 }]);
    expect(c.isDead(rat)).toBe(true);
    expect(c.target(me)).toBeNull();
    expect(await bot.intent('combat:target', { entity: rat })).toMatchObject({ ok: false, code: 'not_attackable' });
    world.close();
  });

  it('needs range, and line of sight for ranged attackers', async () => {
    const { world, instance, s, c } = await game({ range: 3 });
    const bot = await world.bot('ada');
    const me = bot.self().id as EntityId;
    await bot.moveTo(3, 2);
    const behind = dummy(instance, 5, 2);
    const far = dummy(instance, 7, 3);
    s.init(behind);
    s.init(far);
    c.setTarget(me, behind);
    await world.advance({ seconds: 1 });
    expect(s.resource(behind, 'health')?.current).toBe(60);
    c.setTarget(me, far);
    await world.advance({ seconds: 1 });
    expect(s.resource(far, 'health')?.current).toBe(60);
    await bot.moveTo(5, 3);
    await world.advance({ seconds: 1 });
    expect(s.resource(far, 'health')?.current).toBeLessThan(60);
    world.close();
  });

  it('kills and respawns players; the dead cannot act', async () => {
    const { world, instance, s, c } = await game();
    const bot = await world.bot('ada');
    const me = bot.self().id as EntityId;
    await bot.moveTo(5, 3);
    const ogre = dummy(instance, 6, 3, 'Ogre');
    s.init(ogre);
    c.arm(ogre);
    expect(c.setTarget(ogre, me)).toBe(true);
    await world.advance({ seconds: 4 });
    expect(c.isDead(me)).toBe(true);
    expect(bot.self().components[CombatState.id]).toEqual({ inCombat: false, dead: true });
    expect(await bot.step('west')).toMatchObject({ ok: false, code: 'dead' });
    await world.advance({ seconds: 3 });
    expect(c.isDead(me)).toBe(false);
    expect(s.resource(me, 'health')).toEqual({ current: 60, max: 60 });
    await world.advance({ ticks: 2 });
    expect({ x: bot.self().x, y: bot.self().y }).toEqual({ x: 1, y: 1 });
    world.close();
  });

  it('respawns with a share of its own per resource, or keeps one as it was (#152)', async () => {
    const pool = { base: 100 };
    const resources = { health: pool, mana: pool, energy: pool, hunger: pool, rage: pool };
    const { world, s, c } = await game(
      { respawn: { delayMs: 500, restore: 0.5, resources: { energy: 0.25, hunger: 'keep', rage: 0 } } },
      { resources },
    );
    const bot = await world.bot('ada');
    const me = bot.self().id as EntityId;
    for (const r of ['mana', 'energy', 'hunger', 'rage']) s.set(me, r, 7);
    c.damage(null, me, 100);
    expect(c.isDead(me)).toBe(true);
    await world.advance({ seconds: 1 });
    expect(c.isDead(me)).toBe(false);
    const now = Object.fromEntries(Object.keys(resources).map((r) => [r, s.resource(me, r)?.current]));
    expect(now).toEqual({ health: 50, mana: 50, energy: 25, hunger: 7, rage: 0 });
    world.close();
  });

  it('never respawns a player without health, and checks the resource names', async () => {
    const { world, s, c } = await game(
      { respawn: { delayMs: 500, resources: { health: 0 } } },
      { resources: { health: { base: 100 } } },
    );
    const bot = await world.bot('ada');
    const me = bot.self().id as EntityId;
    c.damage(null, me, 1000);
    await world.advance({ seconds: 1 });
    expect([c.isDead(me), s.resource(me, 'health')?.current]).toEqual([false, 1]);
    world.close();
    await expect(game({ respawn: { resources: { health: 'keep' } } })).rejects.toThrow(/Health cannot be kept/);
    await expect(game({ respawn: { resources: { hungre: 'keep' } } })).rejects.toThrow(
      /respawn.resources names 'hungre'.*Use one of: health/,
    );
  });

  it('keeps players from attacking players unless a rule allows it', async () => {
    const { world, c } = await game();
    const ada = await world.bot('ada');
    const bob = await world.bot('bob');
    expect(await ada.intent('combat:target', { entity: bob.self().id })).toMatchObject({ ok: false });
    c.addRule(() => true);
    expect(c.canAttack(ada.self().id as EntityId, bob.self().id as EntityId)).toBe(false);
    world.close();
  });
});
