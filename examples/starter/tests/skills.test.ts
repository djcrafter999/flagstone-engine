import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type {} from '@flagstone-engine/npc/shared';
import type { EntityId } from '@flagstone-engine/schema';
import type {} from '@flagstone-engine/skills/shared';
import { scenario } from '@flagstone-engine/testkit';
import { expect } from 'vitest';

const starter = join(dirname(fileURLToPath(import.meta.url)), '..');

scenario(
  'mend heals while standing still; a firebolt flies at a rat and burns it',
  async (t) => {
    const world = await t.startGame(starter, { seed: 11 });
    const stats = world.server.modules.use('stats');
    const skills = world.server.modules.use('skills');
    const alice = await world.bot('alice');
    const me = alice.self().id as EntityId;
    expect(skills.known(me)).toEqual(['starter:firebolt', 'starter:mend']);

    stats.change(me, 'health', -30);
    const hurt = stats.resource(me, 'health')?.current ?? 0;
    expect(await alice.intent('skills:use', { skill: 'starter:mend' })).toEqual({ ok: true });
    await world.advance({ ms: 1600 });
    expect(stats.resource(me, 'health')?.current).toBeGreaterThan(hurt + 20);

    // Walk to the south-east meadow (a rat may stand on the very tile), then within a few tiles of the nearest rat.
    await alice.moveTo(24, 28);
    expect(Math.max(Math.abs(alice.self().x - 24), Math.abs(alice.self().y - 28))).toBeLessThanOrEqual(2);
    const nearest = () => {
      const self = alice.self();
      return alice
        .entities()
        .filter((e) => e.name === 'Rat')
        .sort((a, b) => Math.hypot(a.x - self.x, a.y - self.y) - Math.hypot(b.x - self.x, b.y - self.y))[0];
    };
    const first = nearest();
    if (first === undefined) throw new Error('no rat in sight');
    for (const dy of [-2, 2]) if ((await alice.moveTo(first.x, first.y + dy)).ok) break;
    const rat = nearest();
    if (rat === undefined) throw new Error('no rat in sight');
    const before = stats.resource(rat.id as EntityId, 'health')?.current ?? 0;
    const mana = stats.resource(me, 'mana')?.current ?? 0;
    expect(await alice.intent('skills:use', { skill: 'starter:firebolt', entity: rat.id })).toEqual({ ok: true });
    expect(stats.resource(me, 'mana')?.current).toBe(mana - 8);
    expect(await alice.intent('skills:use', { skill: 'starter:firebolt', entity: rat.id })).toMatchObject({
      ok: false,
      code: 'cooldown',
    });
    await world.advance({ ms: 800 });
    expect(stats.resource(rat.id as EntityId, 'health')?.current).toBeLessThan(before);
    expect(alice.events().some((e) => e.name === 'skills:landed')).toBe(true);
  },
  60_000,
);
