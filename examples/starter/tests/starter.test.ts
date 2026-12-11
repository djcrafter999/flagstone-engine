import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type {} from '@flagstone-engine/combat/shared';
import type {} from '@flagstone-engine/inventory/shared';
import type {} from '@flagstone-engine/npc/shared';
import { scenario } from '@flagstone-engine/testkit';
import { afterAll, expect } from 'vitest';

const starter = join(dirname(fileURLToPath(import.meta.url)), '..');
const tmp = join(starter, 'tests', '.tmp');
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const near = (a: { x: number; y: number }, b: { x: number; y: number }) =>
  Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) <= 1;

scenario(
  'a player kills a rat, gets XP and picks up its loot',
  async (t) => {
    const world = await t.startGame(starter, { seed: 7 });
    const npc = world.server.modules.use('npc');
    const inventory = world.server.modules.use('inventory');
    const alice = await world.bot('alice');
    const town = world.server.world.instances.list().find((i) => i.mapId === 'starter:town');
    if (town === undefined) throw new Error('no town');
    expect(npc.list(town)).toHaveLength(8); // five rats, the mayor, the trader and the guildmaster
    // Walk to the eastern meadow and pick a fight with the nearest rat.
    expect(await alice.moveTo(22, 26)).toEqual({ ok: true });
    const rat = alice.entities().find((e) => e.name === 'Rat');
    if (rat === undefined) throw new Error('no rat in sight');
    expect(await alice.intent('combat:target', { entity: rat.id })).toEqual({ ok: true });
    for (let i = 0; i < 40 && alice.see(rat.id) !== undefined && npc.state(rat.id as never) !== 'dead'; i++) {
      const r = alice.see(rat.id);
      if (r !== undefined && !near(alice.self(), r))
        await alice.intent('core:moveTo', { x: r.x, y: r.y - 1, floor: 0 });
      await world.advance({ ms: 500 });
    }
    expect(npc.state(rat.id as never)).toBe('dead');
    expect(alice.events().some((e) => e.name === 'stats:xpGained')).toBe(true);
    // Loot: the tail and one roll, owned by alice.
    await world.advance({ ticks: 2 });
    const loot = alice.entities().filter((e) => e.components['inventory:ground'] !== undefined);
    expect(loot.length).toBeGreaterThanOrEqual(2);
    for (const item of loot) {
      if (!near(alice.self(), item)) await alice.moveTo(item.x, item.y);
      expect(await alice.intent('inventory:pickUp', { entity: item.id })).toEqual({ ok: true });
    }
    expect(inventory.count(alice.self().id as never, 'starter:rat_tail')).toBe(1);
  },
  60_000,
);

scenario('boots and plays without any optional module', async (t) => {
  mkdirSync(tmp, { recursive: true });
  const dir = join(mkdtempSync(join(tmp, 'bare-')), 'starter');
  for (const entry of readdirSync(starter))
    if (!['data', 'node_modules', 'tests'].includes(entry))
      cpSync(join(starter, entry), join(dir, entry), { recursive: true });
  const configPath = join(dir, 'flagstone.config.ts');
  const config = readFileSync(configPath, 'utf8')
    .split('\n')
    .filter((l) => !/^import \{ (chat|combat|dialogue|flags|inventory|npc|quests|skills|stats) \}/.test(l))
    .join('\n')
    .replace(/\n {2}modules: \[[\s\S]*?\n {2}\],\n/, '\n');
  writeFileSync(configPath, config);
  const world = await t.startGame(dir);
  expect(world.project.config.modules).toEqual([]);
  const [a, b] = await world.bots('alice', 'bob');
  if (a === undefined || b === undefined) throw new Error('bots missing');
  expect(await a.moveTo(24, 26)).toEqual({ ok: true });
  expect(a.entities().filter((e) => e.name === 'Rat')).toEqual([]);
  expect(await a.say('hello')).toMatchObject({ ok: false });
});
