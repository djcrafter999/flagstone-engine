import { fileURLToPath } from 'node:url';
import { OpenDialogue } from '@flagstone-engine/dialogue/shared';
import type {} from '@flagstone-engine/inventory/shared';
import type {} from '@flagstone-engine/npc/shared';
import type {} from '@flagstone-engine/quests/shared';
import type { EntityId } from '@flagstone-engine/schema';
import { scenario } from '@flagstone-engine/testkit';
import { expect } from 'vitest';

const game = fileURLToPath(new URL('..', import.meta.url));

const near = (a: { x: number; y: number }, b: { x: number; y: number }) =>
  Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) <= 1;

scenario('the elder gives the rat-tail quest by dialogue, and pays for the tails', async (t) => {
  const world = await t.startGame(game);
  const inventory = world.server.modules.use('inventory');
  const quests = world.server.modules.use('quests');
  const alice = await world.bot('alice');
  const id = alice.self().id as EntityId;
  const elder = alice.find('Elder');
  if (elder === undefined) throw new Error('the elder is not in sight');
  // Talk to her from the road in front of her door, and take the quest.
  expect(await alice.moveTo(11, 7)).toEqual({ ok: true });
  expect(await alice.intent('dialogue:talk', { entity: elder.id })).toEqual({ ok: true });
  await world.advance({ ticks: 1 });
  expect(alice.self().get(OpenDialogue)?.text).toContain('Bring me three rat tails');
  expect(await alice.intent('dialogue:choose', { choice: 0 })).toEqual({ ok: true }); // "I will."
  expect(quests.state(id, 'mygame:rat_tails')).toBe('active');
  await alice.intent('dialogue:close', {});
  // With three tails (the other scenario shows where they come from) she pays.
  inventory.give(id, 'mygame:rat_tail', 3);
  expect(quests.state(id, 'mygame:rat_tails')).toBe('ready');
  await alice.intent('dialogue:talk', { entity: elder.id });
  await world.advance({ ticks: 1 });
  expect(alice.self().get(OpenDialogue)?.text).toBe('You have them!');
  expect(await alice.intent('dialogue:choose', { choice: 0 })).toEqual({ ok: true }); // "Here you are."
  expect(quests.state(id, 'mygame:rat_tails')).toBe('done');
  expect(inventory.count(id, 'mygame:rat_tail')).toBe(0);
  expect(inventory.currency(id)).toBe(25);
  expect(inventory.count(id, 'mygame:potion')).toBe(1);
});

scenario(
  'a player walks into the forest, kills a rat and loots its tail',
  async (t) => {
    const world = await t.startGame(game, { seed: 3 });
    const npc = world.server.modules.use('npc');
    const inventory = world.server.modules.use('inventory');
    const alice = await world.bot('alice');
    // The portal at the east end of the road leads to the forest.
    await alice.intent('core:moveTo', { x: 22, y: 9, floor: 0 });
    await alice.waitFor(() => alice.mapId() === 'mygame:forest', { what: 'the forest', timeoutTicks: 1000 });
    expect(await alice.moveTo(12, 8)).toEqual({ ok: true });
    const rat = alice.entities().find((e) => e.name === 'Rat');
    if (rat === undefined) throw new Error('no rat in sight');
    expect(await alice.intent('combat:target', { entity: rat.id })).toEqual({ ok: true });
    for (let i = 0; i < 60 && npc.state(rat.id as EntityId) !== 'dead'; i++) {
      const r = alice.see(rat.id);
      if (r !== undefined && !near(alice.self(), r)) await alice.intent('core:moveTo', { x: r.x, y: r.y, floor: 0 });
      await world.advance({ ms: 500 });
    }
    expect(npc.state(rat.id as EntityId)).toBe('dead');
    await world.advance({ ticks: 2 });
    for (const item of alice.entities().filter((e) => e.components['inventory:ground'] !== undefined)) {
      if (!near(alice.self(), item)) await alice.moveTo(item.x, item.y);
      await alice.intent('inventory:pickUp', { entity: item.id });
    }
    expect(inventory.count(alice.self().id as EntityId, 'mygame:rat_tail')).toBe(1);
  },
  60_000,
);
