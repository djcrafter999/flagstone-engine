import { headlessClient } from '@flagstone-engine/client';
import type { EntityId } from '@flagstone-engine/schema';
import { clientContent } from '@flagstone-engine/server';
import { asciiGame, startGame } from '@flagstone-engine/testkit';
import { describe, expect, it } from 'vitest';
import { stats as statsClient } from '../src/client.ts';
import { stats, statsMath } from '../src/server.ts';
import { Depleted, LeveledUp, Stats, StatsConfigSchema, Vitals } from '../src/shared.ts';

const ROOM = ['#######', '#.....#', '#.....#', '#######'];
const ADMIN = { accountId: null, name: 'console', role: 'admin' } as const;

async function game(config: Record<string, unknown> = {}) {
  const world = await startGame(asciiGame(ROOM, { config: { modules: [[stats, config]], server: { lingerMs: 0 } } }));
  const api = world.server.modules.use('stats');
  return { world, api };
}

describe('stats config', () => {
  it('has working defaults and rejects names that clash or attributes that do not exist', () => {
    const c = StatsConfigSchema.parse({});
    expect(c.attributes).toEqual(['strength', 'agility', 'intellect', 'stamina']);
    expect(c.xpCurve(1)).toBe(100);
    const bad = StatsConfigSchema.safeParse({
      attributes: ['might'],
      resources: { might: { base: 1 } },
      derived: { attack: { from: { strength: 1 } } },
    });
    expect(bad.success).toBe(false);
    expect(bad.error?.issues.map((i) => i.path.join('/'))).toEqual(['resources/might', 'derived/attack/from/strength']);
  });

  it('computes maxima and derived stats from attributes, level and modifiers', () => {
    const math = statsMath(StatsConfigSchema.parse({}));
    const s = { level: 3, xp: 0, attributes: { strength: 7, agility: 5, intellect: 5, stamina: 6 }, resources: {} };
    expect(math.max(s, 'health', [])).toBe(40 + 20 + 24);
    expect(math.value(s, 'attack', [])).toBe(9);
    expect(math.value(s, 'attack', [{ source: 'x', target: 'strength', add: 3, mul: 0 }])).toBe(12);
    expect(math.max(s, 'health', [{ source: 'x', target: 'health', add: 0, mul: 0.5 }])).toBe(126);
  });
});

describe('stats module', () => {
  it('gives new characters full resources and shows public ones to observers', async () => {
    const { world, api } = await game();
    const bot = await world.bot('ada');
    const me = bot.self().id as EntityId;
    expect(api.resource(me, 'health')).toEqual({ current: 60, max: 60 });
    expect(api.level(me)).toBe(1);
    const other = await world.bot('bob');
    await world.advance({ ticks: 2 });
    expect(other.see(me)?.components[Vitals.id]).toEqual({
      level: 1,
      bars: { health: { current: 60, max: 60, color: '#e04848' } },
    });
    expect(other.see(me)?.components[Stats.id]).toBeUndefined();
    expect(bot.self().components[Stats.id]).toMatchObject({ level: 1 });
    world.close();
  });

  it('brings the default mana back from 0; a resource of your own stays there unless it says so', async () => {
    const { world, api } = await game();
    const me = (await world.bot('ada')).self().id as EntityId;
    api.set(me, 'mana', 0);
    await world.advance({ seconds: 10 });
    expect(api.resource(me, 'mana')?.current).toBeGreaterThan(5);
    world.close();

    const own = await game({ resources: { health: { base: 10 }, mana: { base: 20, regenPerSecond: 1 } } });
    const bob = (await own.world.bot('bob')).self().id as EntityId;
    own.api.set(bob, 'mana', 0);
    await own.world.advance({ seconds: 10 });
    expect(own.api.resource(bob, 'mana')?.current).toBe(0);
    own.world.close();
  });

  it('clamps changes, reports depletion, and regenerates except from zero', async () => {
    const { world, api } = await game();
    const bot = await world.bot('ada');
    const me = bot.self().id as EntityId;
    const instance = world.server.world.instanceOf(me);
    const depleted: unknown[] = [];
    instance?.events.on(Depleted, (e) => depleted.push(e));
    expect(api.change(me, 'health', -25)).toBe(-25);
    await world.advance({ seconds: 3 });
    expect(api.resource(me, 'health')?.current).toBe(38);
    expect(api.change(me, 'health', -500)).toBe(-38);
    expect(depleted).toEqual([{ entity: me, resource: 'health' }]);
    await world.advance({ seconds: 3 });
    expect(api.resource(me, 'health')?.current).toBe(0);
    api.restore(me);
    expect(api.resource(me, 'health')?.current).toBe(60);
    api.blockRegen((e, r) => e === me && r === 'mana');
    api.change(me, 'mana', -10);
    await world.advance({ seconds: 3 });
    expect(api.resource(me, 'mana')?.current).toBe(25);
    world.close();
  });

  it('levels up with XP on a replaceable curve and grows attributes', async () => {
    const { world, api } = await game({ xpCurve: (level: number) => level * 10, attributePerLevel: 2 });
    const bot = await world.bot('ada');
    const me = bot.self().id as EntityId;
    api.change(me, 'health', -30);
    api.addXp(me, 35);
    expect(api.level(me)).toBe(3);
    expect(bot.self().components[Stats.id]).toBeDefined();
    expect(api.value(me, 'strength')).toBe(9);
    expect(api.resource(me, 'health')).toEqual({ current: 96, max: 96 });
    await world.advance({ ticks: 1 });
    expect(
      bot
        .events()
        .filter((e) => e.name === LeveledUp.name)
        .map((e) => e.data),
    ).toEqual([
      { entity: me, level: 2 },
      { entity: me, level: 3 },
    ]);
    world.close();
  });

  it('applies timed and sourced modifiers', async () => {
    const { world, api } = await game();
    const bot = await world.bot('ada');
    const me = bot.self().id as EntityId;
    api.addModifier(me, { source: 'gear', target: 'stamina', add: 5 });
    api.addModifier(me, { source: 'buff', target: 'attack', add: 0, mul: 1, durationMs: 1000 });
    expect(api.resource(me, 'health')?.max).toBe(80);
    expect(api.value(me, 'attack')).toBe(14);
    await world.advance({ seconds: 2 });
    expect(api.value(me, 'attack')).toBe(7);
    api.removeModifiers(me, 'gear');
    expect(api.resource(me, 'health')).toEqual({ current: 60, max: 60 });
    world.close();
  });

  it("tells the owner's client the maxima of private resources too (flagstone-engine#23)", async () => {
    const { world, api } = await game();
    const bot = await world.bot('ada');
    const me = bot.self().id as EntityId;
    api.addModifier(me, { source: 'test:ring', target: 'mana', add: 15 });
    api.change(me, 'mana', -20);
    await world.advance({ ticks: 2 });
    const client = headlessClient({
      content: clientContent(world.server.project, 0, world.server.modules.contentTypes),
      modules: [[statsClient, {}]],
    });
    for (const m of bot.received) client.receive(m);
    const own = client.use('stats').own();
    // Mana is not public: Vitals do not carry it, and its maximum is not its current value.
    expect(own?.resources.mana).toEqual(api.resource(me, 'mana'));
    expect(own?.resources.mana?.max).toBeGreaterThan(own?.resources.mana?.current ?? 0);
    expect(own?.resources.health).toEqual(api.resource(me, 'health'));
    world.close();
  });

  it('keeps level, XP and resources across a restart, and has admin commands', async () => {
    const { world, api } = await game();
    const bot = await world.bot('ada');
    const me = bot.self().id as EntityId;
    api.addXp(me, 150);
    api.change(me, 'health', -10);
    const before = world.server.world.instanceOf(me)?.entities.get(me, Stats);
    bot.close();
    await world.advance({ ticks: 1 });
    world.restart();
    const again = await world.bot('ada');
    const after = again.self().id as EntityId;
    expect(world.server.world.instanceOf(after)?.entities.get(after, Stats)).toEqual(before);
    expect(world.server.runCommand('stats:xp ada 1000', ADMIN)).toMatchObject({ ok: true });
    expect(world.server.runCommand('stats:show ada', ADMIN).output).toMatch(/^ada: level \d+/);
    expect(world.server.runCommand('stats:set ada health 1', ADMIN)).toMatchObject({
      ok: true,
      output: 'ada health: 1',
    });
    expect(world.server.runCommand('stats:set ada luck 1', ADMIN).ok).toBe(false);
    world.close();
  });
});
