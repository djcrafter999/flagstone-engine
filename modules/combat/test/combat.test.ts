import type { EntityId, MapId } from '@flagstone-engine/schema';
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

  it('respawns with a share of its own per resource, or keeps one as it was', async () => {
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

  describe('respawnAt', () => {
    const TOWN = 'test:town' as MapId;
    const CRYPT = 'test:crypt' as MapId;

    /** A start room, a town, and a crypt with one copy per run. */
    async function maps() {
      const log: string[] = [];
      const world = await startGame(
        asciiGame(ROOM, {
          config: {
            modules: [stats, [combat, { respawn: { delayMs: 500 } }]],
            server: { lingerMs: 0 },
          },
          maps: { town: { rows: ROOM }, crypt: { rows: ROOM, instancePolicy: 'run' }, cell: { rows: ['###', '###'] } },
        }),
        { log: (line) => log.push(line) },
      );
      const w = world.server.world;
      w.instances.registerPolicy('run', () => 'run-7');
      const c = world.server.modules.use('combat');
      const bot = await world.bot('ada');
      const me = bot.self().id as EntityId;
      const at = () => {
        const instance = w.instanceOf(me);
        const p = instance?.entities.get(me, Position);
        return [instance?.key, p?.x, p?.y, p?.floor];
      };
      const send = async (map: MapId, x: number, y: number) => {
        w.instanceOf(me)?.requestTransfer(me, { map, x, y, floor: 0 });
        await world.advance({ ticks: 1 });
      };
      const die = async () => {
        c.damage(null, me, 1000);
        expect(c.isDead(me)).toBe(true);
        await world.advance({ seconds: 1 });
        expect(c.isDead(me)).toBe(false);
      };
      return { world, c, bot, me, at, send, die, warnings: () => log.filter((l) => l.includes('respawnAt')) };
    }

    it('sends a player to a place on the map they died on or on another one', async () => {
      const { world, c, bot, me, at, send, die, warnings } = await maps();
      let place: ReturnType<Parameters<typeof c.respawnAt>[0]> = { x: 7, y: 3 };
      const asked: unknown[] = [];
      c.respawnAt(() => undefined);
      c.respawnAt((entity) => {
        asked.push([entity, ...at()]);
        return place;
      });
      c.respawnAt(() => ({ x: 2, y: 2 }));
      await bot.moveTo(3, 1);
      const start = at()[0];
      await die();
      expect(asked).toEqual([[me, start, 3, 1, 0]]);
      expect(at()).toEqual([start, 7, 3, 0]);
      place = { map: TOWN, x: 5, y: 1 };
      await die();
      expect(at()).toEqual([`${TOWN}#shared`, 5, 1, 0]);
      // Dying away from the config's map: once more on this one, then the next rule's place.
      place = undefined;
      await die();
      expect(at()).toEqual([`${TOWN}#shared`, 2, 2, 0]);
      // The browser's side saw the same.
      await bot.waitFor(() => bot.mapId() === TOWN && bot.self().x === 2);
      // In a private copy the player stays in that copy.
      await send(CRYPT, 1, 1);
      place = { x: 7, y: 1 };
      await die();
      expect(at()).toEqual([`${CRYPT}#run-7`, 7, 1, 0]);
      // Another map's policy picks the copy.
      await send(TOWN, 1, 1);
      place = { map: CRYPT, x: 6, y: 3 };
      await die();
      expect(at()).toEqual([`${CRYPT}#run-7`, 6, 3, 0]);
      expect(warnings()).toEqual([]);
      world.close();
    });

    it('takes the nearest free tile when the place is taken', async () => {
      const { world, c, at, die, warnings } = await maps();
      c.respawnAt(() => ({ map: TOWN, x: 5, y: 1 }));
      const town = world.server.world.instance(TOWN);
      if (town === undefined) throw new Error('no town');
      dummy(town, 5, 1);
      await die();
      const [key, x, y] = at();
      expect(key).toBe(`${TOWN}#shared`);
      expect(Math.abs(Number(x) - 5) + Math.abs(Number(y) - 1)).toBe(1);
      expect(warnings()).toEqual([]);
      world.close();
    });

    it("uses the config's place, and logs why, when a place cannot be used", async () => {
      const { world, c, at, send, die, warnings } = await maps();
      const start = at()[0];
      const bad = [
        { map: 'test:nowhere', x: 1, y: 1 },
        { x: 1, y: 1, floor: 9 },
        { map: 'test:cell', x: 1, y: 1 },
        { x: 1.5, y: 1 },
      ];
      let place = bad[0];
      c.respawnAt(() => place);
      for (const b of bad) {
        place = b;
        await send(TOWN, 5, 3);
        expect(at()[0]).toBe(`${TOWN}#shared`);
        await die();
        expect(at()).toEqual([start, 1, 1, 0]);
      }
      expect(warnings().map((l) => /\((.*)\)/.exec(l)?.[1])).toEqual([
        'unknown_map',
        'no_free_tile',
        'no_free_tile',
        'x, y and floor must be whole numbers',
      ]);
      world.close();
    });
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
