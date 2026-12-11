import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Bot } from '@flagstone-engine/bots';
import type {} from '@flagstone-engine/combat/shared';
import { OpenDialogue } from '@flagstone-engine/dialogue/shared';
import { Bag } from '@flagstone-engine/inventory/shared';
import type {} from '@flagstone-engine/npc/shared';
import type {} from '@flagstone-engine/quests/shared';
import type { EntityId } from '@flagstone-engine/schema';
import { OpenShop } from '@flagstone-engine/shops/shared';
import { scenario, type TestWorld } from '@flagstone-engine/testkit';
import { expect } from 'vitest';

const starter = join(dirname(fileURLToPath(import.meta.url)), '..');

const near = (a: { x: number; y: number }, b: { x: number; y: number }) =>
  Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) <= 1;

/** Talks to the NPC with this name and returns what it says. */
async function talk(world: TestWorld, bot: Bot, name: string): Promise<string> {
  const npc = bot.find(name);
  if (npc === undefined) throw new Error(`${name} is not in sight`);
  if (!near(bot.self(), npc)) await bot.moveTo(npc.x, npc.y + 1);
  expect(await bot.intent('dialogue:talk', { entity: npc.id })).toEqual({ ok: true });
  await world.advance({ ticks: 1 });
  return bot.self().get(OpenDialogue)?.text ?? '';
}

/** Picks the answer with this text. */
async function answer(world: TestWorld, bot: Bot, text: string): Promise<void> {
  const choices = bot.self().get(OpenDialogue)?.choices ?? [];
  const i = choices.indexOf(text);
  if (i < 0) throw new Error(`No answer '${text}' in ${JSON.stringify(choices)}`);
  expect(await bot.intent('dialogue:choose', { choice: i })).toEqual({ ok: true });
  await world.advance({ ticks: 1 });
}

/** Fights a rat until it dies, then picks up everything it dropped. */
async function killRat(world: TestWorld, bot: Bot): Promise<void> {
  const npc = world.server.modules.use('npc');
  const rat = bot.entities().find((e) => e.name === 'Rat' && npc.state(e.id as EntityId) !== 'dead');
  if (rat === undefined) throw new Error('no live rat in sight');
  expect(await bot.intent('combat:target', { entity: rat.id })).toEqual({ ok: true });
  for (let i = 0; i < 60 && npc.state(rat.id as EntityId) !== 'dead'; i++) {
    const r = bot.see(rat.id);
    if (r !== undefined && !near(bot.self(), r)) await bot.intent('core:moveTo', { x: r.x, y: r.y - 1, floor: 0 });
    await world.advance({ ms: 500 });
  }
  expect(npc.state(rat.id as EntityId)).toBe('dead');
  await world.advance({ ticks: 2 });
  for (const item of bot.entities().filter((e) => e.components['inventory:ground'] !== undefined)) {
    if (!near(bot.self(), item)) await bot.moveTo(item.x, item.y);
    await bot.intent('inventory:pickUp', { entity: item.id });
  }
}

scenario(
  'the mayor gives the rat quest by dialogue; tails for a reward; the reward is sold and bought back at the trader (M6 acceptance)',
  async (t) => {
    const world = await t.startGame(starter, { seed: 3 });
    const quests = world.server.modules.use('quests');
    const inventory = world.server.modules.use('inventory');
    const alice = await world.bot('alice');
    const me = alice.self().id as EntityId;

    expect(await talk(world, alice, 'Mayor Hilde')).toContain('rat problem');
    await answer(world, alice, 'I can help with rats.');
    expect(quests.state(me, 'starter:rat_problem')).toBe('active');
    await answer(world, alice, 'Goodbye');

    // The rats in the south-east meadow.
    await alice.moveTo(22, 26);
    await killRat(world, alice);
    await killRat(world, alice);
    expect(inventory.count(me, 'starter:rat_tail')).toBe(2);
    expect(quests.state(me, 'starter:rat_problem')).toBe('ready');

    await alice.moveTo(14, 10);
    expect(await talk(world, alice, 'Mayor Hilde')).toBe('Are those rat tails I see?');
    const gold = inventory.currency(me);
    await answer(world, alice, 'Here you are.');
    expect(quests.state(me, 'starter:rat_problem')).toBe('done');
    expect(inventory.count(me, 'starter:rat_tail')).toBe(0);
    expect(inventory.currency(me)).toBe(gold + 15);
    expect(alice.self().get(OpenDialogue)?.text).toBe('The town owes you one. Take care out there.');
    await answer(world, alice, 'Goodbye');

    // The reward's potions: sell one to Trader Bram, then buy it back at the price he paid.
    const potions = inventory.count(me, 'starter:potion');
    expect(potions).toBeGreaterThanOrEqual(2);
    expect(await talk(world, alice, 'Trader Bram')).toContain('I buy almost anything');
    await answer(world, alice, 'Show me your goods.');
    const shop = () => alice.self().get(OpenShop);
    expect(shop()?.name).toBe("Bram's Goods");
    const slot =
      alice
        .self()
        .get(Bag)
        ?.slots.findIndex((s) => s?.item === 'starter:potion') ?? -1;
    const paid = shop()?.offers['starter:potion'] ?? 0;
    expect(paid).toBeGreaterThan(0);
    const before = inventory.currency(me);
    expect(await alice.intent('shops:sell', { slot, count: 1 })).toEqual({ ok: true });
    expect(inventory.count(me, 'starter:potion')).toBe(potions - 1);
    expect(inventory.currency(me)).toBe(before + paid);
    await world.advance({ ticks: 1 });
    expect(shop()?.buyBack).toEqual([{ item: 'starter:potion', count: 1, price: paid }]);
    expect(await alice.intent('shops:buyBack', { index: 0 })).toEqual({ ok: true });
    expect(inventory.count(me, 'starter:potion')).toBe(potions);
    expect(inventory.currency(me)).toBe(before);
    expect(await alice.intent('shops:close', {})).toEqual({ ok: true });
  },
  90_000,
);
