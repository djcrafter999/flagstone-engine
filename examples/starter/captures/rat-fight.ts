import { capture } from '@flagstone-engine/cli';

/**
 * The README clip (`pnpm docs:screenshots`): the player and
 * bob, a bot, go out to the rats south of the town hall, kill one together
 * and the player picks up its loot. The browser tests run it too, as a test
 * of real play: every step is a check.
 */
export const ratFight = capture(async (c) => {
  const me = c.player.name;
  await c.admin('lighting:time 10:00');
  await c.admin('weather:set clear');
  await c.admin(`teleport ${me} 18 25`);
  await c.waitFor(async () => (await c.player.attribute('self')) === '18,25', { message: `${me} was not moved` });
  const bob = await c.bot('bob');
  await c.admin('teleport bob 18 26');
  await bob.waitFor(() => bob.self().x === 18 && bob.self().y === 26, { what: 'bob at 18,26' });
  await c.wait(1500);

  c.record({ fps: 10 });
  await c.player.walkTo(21, 25);
  await bob.moveTo(21, 26);
  const isRat = (e: { name: string | undefined; components: Readonly<Record<string, unknown>> }): boolean =>
    e.name === 'Rat' && (e.components['combat:state'] as { dead?: boolean } | undefined)?.dead !== true;
  // The nearest rat of the spawner south-east of here.
  const near = () =>
    bob
      .entities()
      .filter((e) => isRat(e) && Math.abs(e.x - 21) + Math.abs(e.y - 26) <= 7)
      .sort((a, b) => Math.abs(a.x - 21) + Math.abs(a.y - 26) - (Math.abs(b.x - 21) + Math.abs(b.y - 26)))[0];
  await c.waitFor(() => near() !== undefined, { message: 'no rat came near' });
  const rat = near();
  if (rat === undefined) throw new Error('unreachable');
  const alive = (): boolean => {
    const r = bob.see(rat.id);
    return r !== undefined && isRat(r);
  };

  // Both attack: the player clicks the rat (the client chases it), bob walks next to it.
  let fought = 0;
  await c.waitFor(
    async () => {
      if (!alive()) return true;
      const r = bob.see(rat.id);
      if (r !== undefined && fought % 10 === 0) {
        await c.player.click(r.x, r.y).catch(() => undefined);
        if (fought === 0) await bob.intent('combat:target', { entity: rat.id });
      }
      if (
        r !== undefined &&
        fought % 10 === 5 &&
        Math.max(Math.abs(bob.self().x - r.x), Math.abs(bob.self().y - r.y)) > 1
      )
        void bob.moveTo(r.x + (bob.self().x < r.x ? -1 : 1), r.y, 0, 0).catch(() => undefined);
      fought++;
      return false;
    },
    { timeoutMs: 30_000, message: 'the rat did not die within 30 s' },
  );

  // The loot: the rat always drops a tail; the player picks up all of it. It is found by its owners, not by
  // where the rat was last seen: on a slow machine the corpse can be gone before the check above looks again.
  const loot = () =>
    bob.entities().filter((e) => {
      const ground = e.components['inventory:ground'] as { owners: readonly string[] } | undefined;
      return ground?.owners.some((name) => name === me || name === 'bob') === true;
    });
  await c.waitFor(() => loot().length > 0, { message: 'the rat dropped nothing' });
  // The page can be a moment behind bob, and a click aimed while the view still scrolls misses its tile. So
  // before each click the page shows the loot that bob sees, and the player has stood still for longer than
  // a step takes.
  const dropped = new Set(loot().map((e) => e.name));
  const pageShowsLoot = async () => {
    const shown = ((await c.player.attribute('names')) ?? '').split(',').filter((name) => dropped.has(name));
    const lying = loot().map((e) => e.name);
    return shown.sort().join() === lying.sort().join();
  };
  let stoodAt = '';
  let stoodSince = 0;
  const standsStill = async () => {
    const drawn = (await c.player.attribute('self-drawn')) ?? '';
    if (drawn !== stoodAt) {
      stoodAt = drawn;
      stoodSince = Date.now();
    }
    return Date.now() - stoodSince >= 400;
  };
  for (const item of loot()) {
    await c.waitFor(async () => (await standsStill()) && (await pageShowsLoot()), {
      message: `${me} does not stand still and see the loot`,
    });
    await c.player.click(item.x, item.y);
    await c.waitFor(() => bob.see(item.id) === undefined, {
      message: `${me} did not pick up ${item.name ?? 'the loot'}`,
    });
  }
  await c.player.press('KeyI');
  await c.wait(1200);
  await c.stop('rat-fight');

  const bag = (await c.player.panel('inventory:bag')) ?? '';
  c.expect(bag.length > 0, 'the bag window did not open');
  await c.shot('rat-fight-bag', { clip: 'page' });
});
