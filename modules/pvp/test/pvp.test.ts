import { combat } from '@flagstone-engine/combat';
import { inventory } from '@flagstone-engine/inventory';
import { GroundItem } from '@flagstone-engine/inventory/shared';
import { parties } from '@flagstone-engine/parties';
import type { EntityId } from '@flagstone-engine/schema';
import { stats } from '@flagstone-engine/stats';
import { asciiGame, startGame } from '@flagstone-engine/testkit';
import { describe, expect, it } from 'vitest';
import { pvp } from '../src/server.ts';
import { DuelEnded, PlayerKilled, PvpStatus } from '../src/shared.ts';

// x 1-3 is a safe zone, x 9-14 a PvP zone; the rest of the map allows duels only.
const ROOM = ['################', '#..............#', '#..............#', '################'];
const ADMIN = { accountId: null, name: 'console', role: 'admin' } as const;
const files = {
  'content/maps/map/entities.json': [
    { id: 'safe', type: 'pvp_zone', x: 1, y: 1, props: { mode: 'off', width: 3, height: 2 } },
    { id: 'arena', type: 'pvp_zone', x: 9, y: 1, props: { mode: 'on', width: 6, height: 2 } },
  ],
};

async function game() {
  const world = await startGame(
    asciiGame(ROOM, {
      config: {
        modules: [
          [stats, {}],
          [inventory, {}],
          [combat, {}],
          [parties, {}],
          [pvp, { mode: 'duel', dropCurrency: 0.5 }],
        ],
        server: { lingerMs: 0 },
      },
      files,
    }),
  );
  const [ada, bob] = await world.bots('ada', 'bob');
  if (ada === undefined || bob === undefined) throw new Error('no bots');
  const modules = world.server.modules;
  return {
    world,
    ada,
    bob,
    a: ada.self().id as EntityId,
    b: bob.self().id as EntityId,
    api: modules.use('pvp'),
    fight: modules.use('combat'),
  };
}

describe('pvp module', () => {
  it('refuses PvP in a safe zone and allows it in a PvP zone, except within a party', async () => {
    const { world, ada, bob, a, b, api, fight } = await game();
    await ada.moveTo(2, 1);
    await bob.moveTo(3, 2);
    expect(api.modeAt(a)).toBe('off');
    expect(fight.canAttack(a, b)).toBe(false);
    expect(await ada.intent('combat:target', { entity: b })).toEqual({ ok: false, code: 'not_attackable' });
    expect(await ada.intent('pvp:challenge', { entity: b })).toEqual({ ok: false, code: 'no_pvp_here' });

    await ada.moveTo(10, 1);
    await bob.moveTo(11, 1);
    await world.advance({ ms: 300 });
    expect(ada.self().get(PvpStatus)).toEqual({ mode: 'on', duel: null });
    expect(fight.canAttack(a, b)).toBe(true);
    expect(await ada.intent('combat:target', { entity: b })).toEqual({ ok: true });
    // One foot in the safe part of the map is enough to be safe: the stricter place decides.
    await bob.moveTo(8, 1);
    expect(fight.canAttack(a, b)).toBe(false);
    await bob.moveTo(11, 1);
    const party = world.server.modules.use('parties');
    party.invite(a, b);
    party.answer(b, a, true);
    expect(fight.canAttack(a, b)).toBe(false);
    party.leave(b);
    expect(fight.canAttack(a, b)).toBe(true);
    expect(world.server.runCommand('pvp:mode ada', ADMIN).output).toBe('ada: on');
  });

  it('allows duels where the map says so; the winner is announced; a PvP kill drops currency', async () => {
    const { world, ada, bob, a, b, api, fight } = await game();
    await ada.moveTo(5, 1);
    await bob.moveTo(6, 1);
    expect(api.modeAt(a)).toBe('duel');
    expect(fight.canAttack(a, b)).toBe(false);
    expect(await ada.intent('pvp:challenge', { entity: b })).toEqual({ ok: true });
    expect(bob.events().some((e) => e.name === 'pvp:challenged')).toBe(true);
    expect(await bob.intent('pvp:answer', { entity: a, accept: true })).toEqual({ ok: true });
    expect(api.duelOf(a)).toBe(b);
    expect(fight.canAttack(b, a)).toBe(true);
    const ended: unknown[] = [];
    world.instance()?.events.on(DuelEnded, (e) => ended.push(e));
    // Death ends the duel without a penalty.
    world.server.modules.use('inventory').addCurrency(b, 100);
    fight.damage(a, b, 10_000);
    expect(ended).toEqual([{ a, b, winner: a, reason: 'death' }]);
    expect(api.duelOf(a)).toBeUndefined();
    expect(fight.canAttack(a, b)).toBe(false);
    expect(world.server.modules.use('inventory').currency(b)).toBe(100);

    // An open-PvP kill drops half the victim's currency for the killer.
    await world.advance({ seconds: 10 });
    const inv = world.server.modules.use('inventory');
    await ada.moveTo(10, 1);
    await bob.moveTo(11, 2);
    const kills: unknown[] = [];
    world.instance()?.events.on(PlayerKilled, (e) => kills.push(e));
    fight.damage(a, b, 10_000);
    expect(kills).toEqual([{ killer: a, victim: b, dropped: 50 }]);
    expect(inv.currency(b)).toBe(50);
    const instance = world.instance();
    const drop = instance?.entities.with(GroundItem).map((g) => instance.entities.get(g, GroundItem));
    expect(drop).toEqual([expect.objectContaining({ item: null, count: 50, owners: ['ada'] })]);
  });
});
