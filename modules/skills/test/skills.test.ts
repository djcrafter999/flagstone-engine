import { combat } from '@flagstone-engine/combat';
import { npc } from '@flagstone-engine/npc';
import type { EntityId } from '@flagstone-engine/schema';
import { Movement, Position, Transient } from '@flagstone-engine/sim';
import { stats } from '@flagstone-engine/stats';
import { asciiGame, startGame } from '@flagstone-engine/testkit';
import { describe, expect, it } from 'vitest';
import { skills } from '../src/server.ts';
import { circleTiles, KnownSkills, SkillLanded, Statuses } from '../src/shared.ts';

// A wall stands at (6, 3).
const ROOM = [
  '################',
  '#..............#',
  '#..............#',
  '#.....#........#',
  '#..............#',
  '#..............#',
  '#..............#',
  '#..............#',
  '#..............#',
  '################',
];
const ADMIN = { accountId: null, name: 'console', role: 'admin' } as const;

const SKILLS: Record<string, unknown> = {
  bolt: {
    name: 'Bolt',
    range: 10,
    needsSight: false,
    projectile: { sprite: 'test:dummy', speedMs: 50 },
    effects: [{ damage: 10 }],
  },
  fireball: {
    name: 'Fireball',
    targeting: 'tile',
    range: 8,
    shape: { type: 'circle', radius: 1 },
    projectile: { sprite: 'test:dummy', speedMs: 50 },
    effects: [{ damage: 5 }],
  },
  nova: { name: 'Nova', targeting: 'self', shape: { type: 'circle', radius: 2 }, effects: [{ damage: 5 }] },
  breath: { name: 'Breath', targeting: 'direction', shape: { type: 'cone', length: 2 }, effects: [{ damage: 5 }] },
  mend: {
    name: 'Mend',
    targeting: 'self',
    affects: 'allies',
    cost: { mana: 5 },
    cooldownMs: 3000,
    effects: [{ heal: 20 }],
  },
  smite: { name: 'Smite', castMs: 1000, range: 5, effects: [{ damage: 3 }] },
  poison: { name: 'Poison', range: 3, effects: [{ status: 'test:poison' }] },
  stun: { name: 'Stun', range: 3, effects: [{ status: 'test:stun' }] },
  blink: { name: 'Blink', targeting: 'tile', range: 5, effects: [{ teleport: true }] },
  late: { name: 'Late', learnAtLevel: 2, targeting: 'self', effects: [{ heal: 1 }] },
};

const files = () => ({
  'content/sprites/dummy.sprite.json': {
    image: 'hero.png',
    frameWidth: 16,
    frameHeight: 16,
    animations: { idle: { frames: [0], ms: 100 } },
  },
  'content/npcs/dummy.json': {
    name: 'Dummy',
    sprite: 'test:dummy',
    bonus: { health: 200 },
    behaviour: { fightsBack: false },
  },
  ...Object.fromEntries(Object.entries(SKILLS).map(([k, v]) => [`content/skills/${k}.json`, v])),
  'content/statuses/poison.json': {
    name: 'Poison',
    durationMs: 2000,
    stacking: 'stack',
    maxStacks: 3,
    periodic: { everyMs: 500, damage: 2 },
    modifiers: [{ target: 'strength', add: -1 }],
  },
  'content/statuses/stun.json': { name: 'Stun', durationMs: 1000, prevents: ['move', 'cast'] },
});

async function game(config: Record<string, unknown> = {}) {
  const startingSkills = Object.keys(SKILLS)
    .filter((k) => k !== 'late')
    .map((k) => `test:${k}`);
  const modules = [
    [stats, {}],
    [combat, { damage: () => 1 }],
    [npc, { factions: { monsters: { hostileTo: [] } } }],
    [skills, { startingSkills, globalCooldownMs: 0, damage: ({ amount }: { amount: number }) => amount, ...config }],
  ];
  const world = await startGame(asciiGame(ROOM, { config: { modules, server: { lingerMs: 0 } }, files: files() }));
  const instance = world.instance();
  if (instance === undefined) throw new Error('no instance');
  const api = world.server.modules.use('skills');
  const s = world.server.modules.use('stats');
  const spawn = (x: number, y: number): EntityId => {
    const id = world.server.modules.use('npc').spawn(instance, 'test:dummy', { x, y, floor: 0 });
    if (id === null) throw new Error('no room');
    return id;
  };
  const health = (e: EntityId) => s.resource(e, 'health')?.current ?? -1;
  return { world, instance, api, s, spawn, health };
}

describe('skills module', () => {
  it('stops a projectile at a wall; one with a clear path flies and hits', async () => {
    const { world, instance, spawn, health } = await game();
    const bot = await world.bot('ada');
    await bot.moveTo(3, 3);
    const dummy = spawn(9, 3);
    const full = health(dummy);
    const landed: { tiles: unknown[]; targets: number[] }[] = [];
    instance.events.on(SkillLanded, (e) => landed.push(e));

    expect(await bot.intent('skills:use', { skill: 'test:bolt', entity: dummy })).toEqual({ ok: true });
    const bolt = instance.entities.with(Transient).find((e) => instance.entities.has(e, Movement));
    expect(bolt).toBeDefined();
    await world.advance({ ms: 600 });
    expect(landed).toEqual([expect.objectContaining({ tiles: [{ x: 5, y: 3 }], targets: [] })]);
    expect(health(dummy)).toBe(full);
    expect(instance.entities.exists(bolt as EntityId)).toBe(false);

    await bot.moveTo(3, 5);
    expect(await bot.intent('skills:use', { skill: 'test:bolt', entity: dummy })).toEqual({ ok: true });
    await world.advance({ ms: 600 });
    expect(landed[1]?.targets).toEqual([dummy]);
    expect(health(dummy)).toBeLessThan(full);
    world.close();
  });

  it('hits exactly the tiles of an area shape', async () => {
    const { world, instance, spawn, health } = await game();
    const bot = await world.bot('ada');
    await bot.moveTo(9, 5);
    const inside = [spawn(11, 5), spawn(10, 7), spawn(9, 3)];
    const outside = [spawn(11, 7), spawn(12, 5), spawn(7, 3)];
    const before = [...inside, ...outside].map(health);
    const landed: { tiles: { x: number; y: number }[]; targets: number[] }[] = [];
    instance.events.on(SkillLanded, (e) => landed.push(e));
    expect(await bot.intent('skills:use', { skill: 'test:nova' })).toEqual({ ok: true });
    const expected = circleTiles({ x: 9, y: 5 }, 2).map((t) => `${t.x},${t.y}`);
    expect(landed[0]?.tiles.map((t) => `${t.x},${t.y}`)).toEqual(expected);
    expect([...(landed[0]?.targets ?? [])].sort()).toEqual([...inside].sort());
    inside.forEach((e, i) => {
      expect(health(e)).toBeLessThan(before[i] ?? 0);
    });
    outside.forEach((e, i) => {
      expect(health(e)).toBe(before[inside.length + i]);
    });

    // A cone aimed south from (9, 5) reaches (11, 7) but not (12, 5); a fireball's circle lands where it is aimed.
    expect(await bot.intent('skills:use', { skill: 'test:breath', x: 9, y: 9 })).toEqual({ ok: true });
    expect(landed[1]?.targets).toContain(outside[0]);
    expect(landed[1]?.targets).not.toContain(outside[1]);
    expect(await bot.intent('skills:use', { skill: 'test:fireball', x: 12, y: 6 })).toEqual({ ok: true });
    await world.advance({ ms: 400 });
    expect(landed[2]?.tiles).toHaveLength(9);
    expect(landed[2]?.targets).toEqual(expect.arrayContaining([outside[0], outside[1], inside[0]]));
    world.close();
  });

  it('applies, stacks, ticks and ends statuses; stuns stop moving and casting', async () => {
    const { world, instance, api, s, spawn, health } = await game();
    const bot = await world.bot('ada');
    const me = bot.self().id as EntityId;
    const dummy = spawn(3, 1);
    const full = health(dummy);
    const strength = s.value(dummy, 'strength');
    expect(await bot.intent('skills:use', { skill: 'test:poison', entity: dummy })).toEqual({ ok: true });
    await bot.intent('skills:use', { skill: 'test:poison', entity: dummy });
    expect(api.statuses(dummy)).toEqual([{ id: 'test:poison', stacks: 2, leftMs: 2000 }]);
    expect(s.value(dummy, 'strength')).toBe(strength - 2);
    await world.advance({ ms: 1100 });
    expect(health(dummy)).toBe(full - 2 * 2 * 2); // two ticks of two stacks
    expect(instance.entities.get(dummy, Statuses)?.list[0]?.stacks).toBe(2);
    await world.advance({ ms: 1000 });
    expect(api.statuses(dummy)).toEqual([]);
    expect(s.value(dummy, 'strength')).toBe(strength);

    // Stunned: no walking, no casting, until it wears off.
    expect(api.applyStatus(me, 'test:stun')).toBe(1);
    expect(await bot.intent('core:moveTo', { x: 5, y: 5, floor: 0 })).toEqual({ ok: false, code: 'prevented' });
    expect(await bot.intent('skills:use', { skill: 'test:nova' })).toEqual({ ok: false, code: 'prevented' });
    await world.advance({ ms: 1100 });
    expect(await bot.intent('core:moveTo', { x: 5, y: 5, floor: 0 })).toEqual({ ok: true });
    world.close();
  });

  it('casts, interrupts, pays, cools down, checks range and sight, heals and blinks', async () => {
    const { world, instance, api, s, spawn, health } = await game();
    const bot = await world.bot('ada');
    const me = bot.self().id as EntityId;
    const dummy = spawn(4, 1);
    const full = health(dummy);
    expect(await bot.intent('skills:use', { skill: 'test:smite', entity: dummy })).toEqual({ ok: true });
    expect(await bot.intent('skills:use', { skill: 'test:nova' })).toEqual({ ok: false, code: 'casting' });
    await bot.intent('core:step', { dir: 'south' });
    await world.advance({ ms: 1100 });
    expect(health(dummy)).toBe(full);
    expect(bot.events().some((e) => e.name === 'skills:castInterrupted')).toBe(true);
    expect(await bot.intent('skills:use', { skill: 'test:smite', entity: dummy })).toEqual({ ok: true });
    await world.advance({ ms: 1100 });
    expect(health(dummy)).toBe(full - 3);

    s.change(me, 'health', -30);
    const mana = s.resource(me, 'mana')?.current ?? 0;
    expect(await bot.intent('skills:use', { skill: 'test:mend' })).toEqual({ ok: true });
    expect(s.resource(me, 'mana')?.current).toBe(mana - 5);
    expect(api.cooldown(me, 'test:mend')).toBe(3000);
    expect(await bot.intent('skills:use', { skill: 'test:mend' })).toEqual({ ok: false, code: 'cooldown' });
    s.set(me, 'mana', 0);
    await world.advance({ ms: 3000 });
    expect(await bot.intent('skills:use', { skill: 'test:mend' })).toEqual({ ok: false, code: 'cost' });

    expect(await bot.intent('skills:use', { skill: 'test:poison', entity: 999 })).toEqual({
      ok: false,
      code: 'no_target',
    });
    const far = spawn(13, 8);
    expect(await bot.intent('skills:use', { skill: 'test:poison', entity: far })).toEqual({
      ok: false,
      code: 'out_of_range',
    });
    await bot.moveTo(5, 3);
    const hidden = spawn(8, 3);
    expect(await bot.intent('skills:use', { skill: 'test:poison', entity: hidden })).toEqual({
      ok: false,
      code: 'no_sight',
    });
    expect(await bot.intent('skills:use', { skill: 'test:nope' })).toEqual({ ok: false, code: 'unknown_skill' });
    expect(await bot.intent('skills:use', { skill: 'test:late' })).toEqual({ ok: false, code: 'not_known' });

    expect(await bot.intent('skills:use', { skill: 'test:blink', x: 5, y: 7 })).toEqual({ ok: true });
    expect(instance.entities.get(me, Position)).toMatchObject({ x: 5, y: 7 });
    world.close();
  });

  it('learns at a level, keeps a hotbar, and keeps statuses over a restart', async () => {
    const { world, api, s } = await game();
    const bot = await world.bot('ada');
    const me = bot.self().id as EntityId;
    expect(api.knows(me, 'test:late')).toBe(false);
    s.addXp(me, s.xpToNext(1));
    expect(api.knows(me, 'test:late')).toBe(true);
    expect(await bot.intent('skills:hotbar', { slot: 0, skill: 'test:late' })).toEqual({ ok: true });
    expect(await bot.intent('skills:hotbar', { slot: 1, skill: 'test:nope' })).toEqual({
      ok: false,
      code: 'not_known',
    });
    await world.advance({ ticks: 1 });
    expect(bot.self().get(KnownSkills)?.hotbar[0]).toBe('test:late');
    expect(world.server.runCommand('skills:status ada test:poison', ADMIN)).toMatchObject({ ok: true });
    await world.advance({ ms: 1000 });
    bot.close();
    await world.advance({ ticks: 1 });
    world.restart();
    const again = await world.bot('ada');
    const me2 = again.self().id as EntityId;
    const api2 = world.server.modules.use('skills');
    expect(api2.knows(me2, 'test:late')).toBe(true);
    const left = api2.statuses(me2)[0];
    expect(left?.id).toBe('test:poison');
    expect(left?.leftMs).toBeGreaterThan(0);
    expect(left?.leftMs).toBeLessThan(1500);
    expect(world.server.runCommand('skills:show ada', ADMIN).output).toContain('test:poison');
    world.close();
  });
});
