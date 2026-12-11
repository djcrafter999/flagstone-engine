import type { EntityId } from '@flagstone-engine/schema';
import { defineScript } from '@flagstone-engine/sim';
import { asciiGame, startGame } from '@flagstone-engine/testkit';
import { describe, expect, it } from 'vitest';
import { flags } from '../src/server.ts';
import { FlagChanged } from '../src/shared.ts';

const ROOM = ['#####', '#...#', '#####'];
const ADMIN = { accountId: null, name: 'console', role: 'admin' } as const;
const visit = defineScript<{ entity: EntityId }>('test:visit', (ctx, { entity }) => {
  ctx.use('flags').add(entity, 'test:visits');
});

async function game(config: Record<string, unknown> = {}) {
  const world = await startGame(asciiGame(ROOM, { config: { modules: [[flags, config]], server: { lingerMs: 0 } } }), {
    scripts: [visit],
  });
  return { world, api: world.server.modules.use('flags') };
}

describe('flags module', () => {
  it('sets, counts and clears flags, from the API and from scripts', async () => {
    const { world, api } = await game();
    const ada = await world.bot('ada');
    const me = ada.self().id as EntityId;
    const instance = world.instance();
    if (instance === undefined) throw new Error('no instance');
    const changes: unknown[] = [];
    instance.events.on(FlagChanged, (e) => changes.push(e));
    expect(api.get(me, 'elder.met')).toBe(0);
    expect(api.set(me, 'elder.met')).toBe(true);
    expect(api.is(me, 'elder.met')).toBe(true);
    world.server.world.scripts.run('test:visit', instance, { entity: me });
    world.server.world.scripts.run('test:visit', instance, { entity: me });
    expect(api.get(me, 'test:visits')).toBe(2);
    expect(api.add(me, 'test:visits', -2)).toBe(0);
    expect(api.all(me)).toEqual({ 'elder.met': 1 });
    expect(api.set(me, 'Bad Name')).toBe(false);
    api.clear(me, 'elder.met');
    expect(api.all(me)).toEqual({});
    expect(api.get(99_999 as EntityId, 'x')).toBe(0);
    expect(changes).toHaveLength(5);
    world.close();
  });

  it('limits the number of flags', async () => {
    const { world, api } = await game({ maxFlags: 2 });
    const me = (await world.bot('ada')).self().id as EntityId;
    expect(api.set(me, 'a')).toBe(true);
    expect(api.set(me, 'b')).toBe(true);
    expect(api.set(me, 'c')).toBe(false);
    expect(api.set(me, 'a', 5)).toBe(true);
    world.close();
  });

  it('keeps flags across a restart and has admin commands', async () => {
    const { world } = await game();
    const bot = await world.bot('ada');
    expect(world.server.runCommand('flags:set ada quest.rats 3', ADMIN)).toMatchObject({ ok: true });
    expect(world.server.runCommand('flags:set ada BAD', ADMIN).ok).toBe(false);
    bot.close();
    await world.advance({ ticks: 1 });
    world.restart();
    const again = await world.bot('ada');
    expect(world.server.modules.use('flags').get(again.self().id as EntityId, 'quest.rats')).toBe(3);
    expect(world.server.runCommand('flags:show ada', ADMIN).output).toBe('quest.rats = 3');
    expect(world.server.runCommand('flags:show nobody', ADMIN).ok).toBe(false);
    world.close();
  });
});
