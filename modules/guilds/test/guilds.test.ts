import { chat } from '@flagstone-engine/chat';
import type { EntityId } from '@flagstone-engine/schema';
import { asciiGame, startGame } from '@flagstone-engine/testkit';
import { describe, expect, it } from 'vitest';
import { guilds } from '../src/server.ts';
import { Membership, Roster } from '../src/shared.ts';

const ROOM = ['########', '#......#', '########'];
const ADMIN = { accountId: null, name: 'console', role: 'admin' } as const;

async function game() {
  const world = await startGame(
    asciiGame(ROOM, {
      config: {
        modules: [
          [chat, {}],
          [guilds, {}],
        ],
        server: { lingerMs: 0 },
      },
    }),
  );
  const [ada, bob, cy] = await world.bots('ada', 'bob', 'cy');
  if (ada === undefined || bob === undefined || cy === undefined) throw new Error('no bots');
  const id = (b: typeof ada) => b.self().id as EntityId;
  return { world, ada, bob, cy, a: id(ada), b: id(bob), c: id(cy) };
}

describe('guilds module', () => {
  it('creates, invites, ranks, chats and kicks; the roster outlives logouts and restarts', async () => {
    const { world, ada, bob, cy, a, b } = await game();
    const api = () => world.server.modules.use('guilds');
    expect(await ada.intent('guilds:create', { name: 'x' })).toEqual({ ok: false, code: 'bad_name' });
    expect(await ada.intent('guilds:create', { name: 'Iron  Owls' })).toEqual({ ok: true });
    expect(await bob.intent('guilds:create', { name: 'iron owls' })).toEqual({ ok: false, code: 'name_taken' });
    expect(api().guildOf(a)).toEqual({ guild: '1', name: 'Iron Owls', rank: 'leader' });

    expect(await ada.intent('guilds:invite', { name: 'bob' })).toEqual({ ok: true });
    expect(await bob.intent('guilds:answer', { guild: '1', accept: true })).toEqual({ ok: true });
    await ada.intent('guilds:invite', { name: 'cy' });
    await cy.intent('guilds:answer', { guild: '1', accept: true });
    expect(api().together(a, b)).toBe(true);
    // Members cannot invite or kick; the leader promotes bob to officer, who can.
    expect(await bob.intent('guilds:kick', { name: 'cy' })).toEqual({ ok: false, code: 'not_allowed' });
    expect(await ada.intent('guilds:setRank', { name: 'bob', rank: 'officer' })).toEqual({ ok: true });
    expect(await bob.intent('guilds:setRank', { name: 'ada', rank: 'member' })).toEqual({
      ok: false,
      code: 'not_allowed',
    });
    expect(await bob.intent('guilds:motd', { text: 'Raid at dusk' })).toEqual({ ok: true });
    await world.advance({ ticks: 1 });
    expect(cy.self().get(Roster)?.motd).toBe('Raid at dusk');
    expect(bob.self().get(Membership)?.name).toBe('Iron Owls');
    expect(await cy.say('hi guild', 'guilds:guild')).toEqual({ ok: true });
    await world.advance({ ticks: 1 });
    expect(ada.heard().some((l) => l.text === 'hi guild')).toBe(true);

    // Kicked while offline: the saved membership is corrected on the next login.
    cy.close();
    await world.advance({ ticks: 2 });
    expect(await bob.intent('guilds:kick', { name: 'cy' })).toEqual({ ok: true });
    world.restart();
    const back = await world.bot('cy');
    await world.advance({ ticks: 1 });
    expect(back.self().get(Membership) ?? null).toBeNull();
    const ada2 = await world.bot('ada');
    await world.advance({ ticks: 1 });
    expect(
      ada2
        .self()
        .get(Roster)
        ?.members.map((m) => [m.name, m.rank, m.online]),
    ).toEqual([
      ['ada', 'leader', true],
      ['bob', 'officer', false],
    ]);
    expect(world.server.runCommand('guilds:show Iron Owls', ADMIN).output).toBe(
      'Iron Owls: ada (leader), bob (officer)',
    );

    // The leader leaving hands the lead to the highest rank.
    expect(await ada2.intent('guilds:leave', {})).toEqual({ ok: true });
    expect(api().guild('1')?.members).toEqual({ bob: 'leader' });
    expect(world.server.runCommand('guilds:list', ADMIN).output).toBe('1: Iron Owls (1 members)');
  });
});
