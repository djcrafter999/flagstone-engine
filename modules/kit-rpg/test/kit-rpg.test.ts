import { asciiGame, startGame } from '@flagstone-engine/testkit';
import { describe, expect, it } from 'vitest';
import { KIT_RPG_MODULES, kitRpg } from '../src/index.ts';

describe('kit-rpg', () => {
  it('sets up every RPG module with its defaults, and takes overrides and leave-outs', async () => {
    const world = await startGame(
      asciiGame(['#####', '#...#', '#####'], {
        config: { modules: kitRpg({ inventory: { bagSlots: 30 }, pvp: false }), server: { lingerMs: 0 } },
      }),
    );
    const modules = world.server.modules;
    for (const id of KIT_RPG_MODULES.filter((m) => m !== 'pvp')) expect(modules.has(id)).toBe(true);
    expect(modules.has('pvp')).toBe(false);
    expect(modules.use('inventory').config.bagSlots).toBe(30);
    expect(modules.use('npc').hostile('monsters', 'players')).toBe(true);
    const bot = await world.bot('ada');
    expect(await bot.say('hello')).toEqual({ ok: true });
    expect(kitRpg()).toHaveLength(16);
    world.close();
  });
});
