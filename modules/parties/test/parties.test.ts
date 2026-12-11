import { chat } from '@flagstone-engine/chat';
import { combat } from '@flagstone-engine/combat';
import { inventory } from '@flagstone-engine/inventory';
import { GroundItem } from '@flagstone-engine/inventory/shared';
import { npc } from '@flagstone-engine/npc';
import type { EntityId } from '@flagstone-engine/schema';
import { stats } from '@flagstone-engine/stats';
import { Stats } from '@flagstone-engine/stats/shared';
import { asciiGame, startGame } from '@flagstone-engine/testkit';
import { describe, expect, it } from 'vitest';
import { parties } from '../src/server.ts';
import { PartyFrame } from '../src/shared.ts';

const ROOM = ['##################', '#................#', '#................#', '##################'];
const ADMIN = { accountId: null, name: 'console', role: 'admin' } as const;
const files = {
  'content/sprites/body.sprite.json': {
    image: 'hero.png',
    frameWidth: 16,
    frameHeight: 16,
    animations: { idle: { frames: [0], ms: 100 } },
  },
  'content/items/tail.json': { name: 'Tail', stackable: true },
  'content/loot_tables/rat.json': { rolls: 0, always: [{ item: 'test:tail' }] },
  'content/npcs/rat.json': { name: 'Rat', sprite: 'test:body', xp: 30, loot: 'test:rat', faction: 'monsters' },
};

async function game(config: Record<string, unknown> = {}) {
  const world = await startGame(
    asciiGame(ROOM, {
      config: {
        modules: [
          [stats, {}],
          [inventory, {}],
          [combat, {}],
          [npc, { factions: { monsters: { hostileTo: ['players'] } } }],
          [chat, {}],
          [parties, config],
        ],
        server: { lingerMs: 0 },
      },
      files,
    }),
  );
  const [ada, bob, cy] = await world.bots('ada', 'bob', 'cy');
  if (ada === undefined || bob === undefined || cy === undefined) throw new Error('no bots');
  const id = (b: typeof ada) => b.self().id as EntityId;
  return { world, ada, bob, cy, a: id(ada), b: id(bob), c: id(cy), api: world.server.modules.use('parties') };
}

describe('parties module', () => {
  it('invites, joins, chats, kicks, promotes and leaves', async () => {
    const { world, ada, bob, cy, a, b, c, api } = await game({ maxSize: 3 });
    expect(await ada.intent('parties:invite', { name: 'nobody' })).toEqual({ ok: false, code: 'not_a_player' });
    expect(await ada.intent('parties:invite', { name: 'bob' })).toEqual({ ok: true });
    expect(bob.events().some((e) => e.name === 'parties:invited')).toBe(true);
    expect(await bob.intent('parties:answer', { entity: c, accept: true })).toEqual({ ok: false, code: 'no_invite' });
    expect(await bob.intent('parties:answer', { entity: a, accept: true })).toEqual({ ok: true });
    expect(api.together(a, b)).toBe(true);
    expect(api.members(b)).toEqual([a, b]);
    expect(await bob.intent('parties:invite', { name: 'cy' })).toEqual({ ok: false, code: 'not_leader' });
    await ada.intent('parties:invite', { name: 'cy' });
    await cy.intent('parties:answer', { entity: a, accept: true });
    await world.advance({ ticks: 1 });
    expect(
      ada
        .self()
        .get(PartyFrame)
        ?.members.map((m) => m.name),
    ).toEqual(['ada', 'bob', 'cy']);

    // Party chat reaches members only.
    expect(await bob.say('hello team', 'parties:party')).toEqual({ ok: true });
    await world.advance({ ticks: 1 });
    expect(cy.heard().some((l) => l.text === 'hello team')).toBe(true);

    expect(await bob.intent('parties:kick', { entity: c })).toEqual({ ok: false, code: 'not_leader' });
    expect(await ada.intent('parties:promote', { entity: b })).toEqual({ ok: true });
    expect(api.leader(a)).toBe(b);
    expect(await bob.intent('parties:kick', { entity: c })).toEqual({ ok: true });
    expect(api.partyOf(c)).toBeUndefined();
    expect(await cy.say('anyone?', 'parties:party')).toEqual({ ok: false, code: 'not_in_party' });
    expect(world.server.runCommand('parties:show', ADMIN).output).toBe('#1: bob, ada');
    // A party of one disbands.
    expect(await ada.intent('parties:leave', {})).toEqual({ ok: true });
    expect(api.partyOf(b)).toBeUndefined();
    await world.advance({ ms: 600 });
    expect(bob.self().get(PartyFrame) ?? null).toBeNull();
  });

  it('splits kill XP among members near the kill; loot goes to the party in turn', async () => {
    const { world, ada, bob, cy, a, b, c, api } = await game({ loot: 'roundRobin' });
    await ada.intent('parties:invite', { name: 'bob' });
    await bob.intent('parties:answer', { entity: a, accept: true });
    await ada.intent('parties:invite', { name: 'cy' });
    await cy.intent('parties:answer', { entity: a, accept: true });
    expect(api.members(a)).toHaveLength(3);
    await cy.moveTo(16, 2); // out of share range for a kill near (2, 1)
    const npcs = world.server.modules.use('npc');
    const combatApi = world.server.modules.use('combat');
    const instance = world.instance();
    if (instance === undefined) throw new Error('no instance');
    const kill = async () => {
      const rat = npcs.spawn(instance, 'test:rat', { x: 3, y: 1, floor: 0 });
      if (rat === null) throw new Error('no room');
      combatApi.damage(a, rat, 1000);
      await world.advance({ ticks: 1 });
    };
    const xp = () => [a, b, c].map((e) => instance.entities.get(e, Stats)?.xp ?? 0);
    await kill();
    // 30 XP split between the two members near the kill; cy is too far.
    expect(xp()).toEqual([15, 15, 0]);
    const owners = () =>
      instance.entities
        .with(GroundItem)
        .map((g) => instance.entities.get(g, GroundItem)?.owners ?? [])
        .at(-1);
    expect(owners()).toEqual(['ada']);
    await kill();
    expect(owners()).toEqual(['bob']);
    await kill();
    expect(owners()).toEqual(['ada']);
  }, 20_000);
});
