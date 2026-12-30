/**
 * One run of the crash test (tools/crash/test/crash.test.ts), in its own
 * process so that it can die as a server does: boots the crash game on a
 * SQLite file, plays ada and bob in simulated time (walk, drop, pick up,
 * use a chest together, build walls, bank gems, trade, log out and back in) and dies by SIGKILL where the plan says.
 * Appends one JSON line per tick and two per save (before, after) to the journal,
 * synchronously, so the journal holds everything up to the kill.
 *
 *   node tools/crash/src/child.ts <database> <journal> '<plan as JSON>'
 */
import { appendFileSync } from 'node:fs';
import type { Bot } from '@flagstone-engine/bots';
import { Bag, Container, GroundItem } from '@flagstone-engine/inventory/shared';
import type { EntityId } from '@flagstone-engine/schema';
import { type SaveBatch, SqliteStorage } from '@flagstone-engine/server';
import { Name, PlayerControlled, Position } from '@flagstone-engine/sim';
import { startGame } from '@flagstone-engine/testkit';
import {
  batchState,
  CHEST,
  CHEST_AT,
  type CharacterState,
  type CrashPlan,
  characterState,
  crashGame,
  GEM,
  type JournalLine,
  SAVE_TICKS,
  START_COINS,
  START_GEMS,
  storedState,
  type WorldState,
  wallCount,
} from './game.ts';

const [db, journal, planJson] = process.argv.slice(2);
if (db === undefined || journal === undefined || planJson === undefined)
  throw new Error('usage: child.ts <database> <journal> <plan>');
const plan = JSON.parse(planJson) as CrashPlan;

const write = (line: JournalLine): void => appendFileSync(journal, `${JSON.stringify(line)}\n`);

/** Dies at once, as a power cut or `kill -9` would: no shutdown, no save. */
function die(): never {
  process.kill(process.pid, 'SIGKILL');
  // SIGKILL to oneself is delivered before kill() returns; block in case it is not.
  for (;;) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000);
}

/** The batch as given, except that its last record is followed by death, before COMMIT. */
function dyingBatch(batch: SaveBatch): SaveBatch {
  const set = [...(batch.store?.set ?? [])];
  const records = set.values.bind(set);
  // The storage writes the store's keys last.
  Object.defineProperty(set, Symbol.iterator, {
    value: function* () {
      yield* records();
      die();
    },
  });
  return { ...batch, store: { set, removed: batch.store?.removed ?? [] } };
}

const storage = new SqliteStorage({ path: db });
const before = storedState(storage);
const firstRun = Object.keys(before.characters).length === 0;
const world = await startGame(crashGame(), { storage, seed: 7 });
const server = world.server;

// Which save is running: an interval save is the server's own `save()` at
// the end of a tick that is a multiple of the interval; anything else (a
// trade's, a logout's) is another save.
let inSave = false;
let inTick = false;
let otherSaves = 0;
let journaling = false;
let dieAfterTick = false;
const intervalSave = server.save.bind(server);
server.save = (all?: boolean): number => {
  inSave = true;
  try {
    return intervalSave(all);
  } finally {
    inSave = false;
  }
};
const storageSave = storage.save.bind(storage);
storage.save = (batch: SaveBatch, now: number): void => {
  const kind = inSave && inTick && world.tick % SAVE_TICKS === 0 ? 'interval' : 'other';
  if (kind === 'other' && journaling) otherSaves++;
  const tick = world.tick;
  const dies =
    journaling &&
    plan.kind === 'inSave' &&
    plan.save === kind &&
    (plan.save === 'interval' ? tick >= plan.fromTick : otherSaves === plan.nth);
  if (journaling) write({ type: 'saving', tick, kind, state: batchState(batch, storage), dies });
  storageSave(dies ? dyingBatch(batch) : batch, now);
  if (!journaling) return;
  write({ type: 'saved', tick });
  // Dies once the save's tick has ended (and is journaled), or now between ticks.
  if (plan.kind === 'afterSave' && kind === 'other' && otherSaves === plan.nth) {
    if (inTick) dieAfterTick = true;
    else die();
  }
};

/** The live world: online characters as they stand, offline ones as last known. */
let known: Record<string, CharacterState> = { ...before.characters };
function liveState(): WorldState {
  const characters: Record<string, CharacterState> = { ...known };
  const instances = server.world.instances.list();
  for (const p of server.players()) {
    const instance = instances.find((i) => i.key === p.instance);
    const place = instance?.entities.get(p.entity, Position);
    const bag = instance?.entities.get(p.entity, Bag);
    if (place !== undefined && bag !== undefined) characters[p.name] = characterState(place, bag);
  }
  known = characters;
  const ground: Record<string, number> = {};
  const chests: Record<string, number> = {};
  const walls: Record<string, number> = {};
  for (const instance of instances) {
    if (!instance.map.meta.persistence.entities) continue;
    let n = 0;
    for (const id of instance.entities.with(GroundItem)) {
      const g = instance.entities.get(id, GroundItem);
      if (g?.item === GEM) n += g.count;
    }
    ground[`${instance.mapId}/${instance.instanceKey}`] = n;
    let inside = 0;
    for (const id of instance.entities.with(Container))
      for (const s of instance.entities.get(id, Container)?.slots ?? []) if (s?.item === GEM) inside += s.count;
    chests[`${instance.mapId}/${instance.instanceKey}`] = inside;
    walls[`${instance.mapId}/${instance.instanceKey}`] = wallCount(instance.tileOverrides());
  }
  return { characters, ground, chests, walls, bank: server.modules.use('crash').bank() };
}

// Every tick ends with a journal line, and an `atTick` plan dies after its tick.
const runTick = server.tick.bind(server);
server.tick = () => {
  inTick = true;
  let result: ReturnType<typeof runTick>;
  try {
    result = runTick();
  } finally {
    inTick = false;
  }
  if (journaling) {
    write({ type: 'tick', tick: world.tick, state: liveState() });
    if (dieAfterTick || (plan.kind === 'atTick' && world.tick >= plan.tick)) die();
  }
  return result;
};

const inventory = server.modules.use('inventory');
const id = (bot: Bot): EntityId => bot.self().id as EntityId;
let ada = await world.bot('ada');
const bob = await world.bot('bob');
if (firstRun) {
  for (const bot of [ada, bob]) {
    inventory.give(id(bot), GEM, START_GEMS);
    inventory.addCurrency(id(bot), START_COINS);
  }
  const built = server.modules.use('building').place(id(ada), CHEST, CHEST_AT);
  if (!built.ok) throw new Error(`no chest: ${built.code}`);
  intervalSave(true);
}
known = { ...storedState(storage).characters };
write({ type: 'ready', state: storedState(storage) });
journaling = true;
process.stdout.write('ready\n');

const ok = async (bot: Bot, intent: string, data: unknown): Promise<void> => {
  const result = await bot.intent(intent, data);
  if (!result.ok)
    throw new Error(`${bot.name}: ${intent} ${JSON.stringify(data)} was refused: ${JSON.stringify(result)}`);
};
const walk = async (bot: Bot, x: number, y: number): Promise<void> => {
  await ok(bot, 'core:moveTo', { x, y, floor: 0 });
  await bot.waitFor(() => !bot.self().moving && bot.self().x === x && bot.self().y === y, {
    what: `${bot.name} at ${x},${y}`,
  });
};
const gemSlot = (bot: Bot): number =>
  bot
    .self()
    .get(Bag)
    ?.slots.findIndex((s) => s?.item === GEM) ?? -1;
const gemCount = (bot: Bot): number =>
  bot
    .self()
    .get(Bag)
    ?.slots.reduce((n, s) => n + (s?.item === GEM ? s.count : 0), 0) ?? 0;
const groundGems = (): number[] => {
  const instance = world.instance();
  return (instance?.entities.with(GroundItem) ?? []).filter((e) => instance?.entities.get(e, GroundItem)?.item === GEM);
};
const groundGem = (): number => {
  const e = groundGems()[0];
  if (e === undefined) throw new Error('no gem on the ground');
  return e;
};

const chest = (): number => {
  const e = world
    .instance()
    ?.entities.with(Name)
    .find((n) => world.instance()?.entities.get(n, Name)?.name === 'Chest');
  if (e === undefined) throw new Error('no chest');
  return e;
};
/** The gems a player needs to get through any cycle. */
const CYCLE_GEMS = 5;
const wallsUp = (): number[] => (world.instance()?.tileOverrides() ?? []).map((t) => t.x);
const banked = (bot: Bot): number => {
  const owner = world.instance()?.entities.get(id(bot), PlayerControlled)?.characterId;
  return owner === undefined ? 0 : (server.modules.use('crash').bank()[owner] ?? 0);
};
const poorerFirst = (): [Bot, Bot] => (gemCount(ada) < gemCount(bob) ? [ada, bob] : [bob, ada]);

for (let cycle = 0; ; cycle++) {
  // Walk: progress that only the interval save keeps.
  await walk(bob, 2, 2);
  await walk(ada, 9, 2);
  await walk(ada, 3, 2);
  // Killed while a player's gems were all in the chest: the poorer player takes them out first.
  await world.advance({ ticks: 1 });
  const [taker] = poorerFirst();
  const inside = inventory.containers.slots(chest() as EntityId)?.[0]?.count ?? 0;
  if (inside > 1 || (inside === 1 && gemCount(taker) === 0)) {
    const entity = chest();
    const into = gemSlot(taker) >= 0 ? gemSlot(taker) : (taker.self().get(Bag)?.slots.indexOf(null) ?? 0);
    await ok(taker, 'inventory:openContainer', { entity });
    await ok(taker, 'inventory:store', { entity, from: { container: 0 }, to: { bag: into } });
    await world.advance({ ticks: 1 });
  }
  // Every kill can leave a gem more on the ground, in the walls or in the bank, until a player has
  // none. So take back all but two walls and a banked gem each, let the poorer player pick up
  // what lies on the ground, and give that player what is still missing from the richer one.
  for (const x of wallsUp().slice(2)) await ok(poorerFirst()[0], 'crash:wall', { x });
  for (const bot of [ada, bob]) for (let n = banked(bot); n > 1; n--) await ok(bot, 'crash:bank', { put: false });
  await world.advance({ ticks: 1 });
  for (const e of groundGems()) {
    await ok(poorerFirst()[0], 'inventory:pickUp', { entity: e });
    await world.advance({ ticks: 1 });
  }
  const [poor, rich] = poorerFirst();
  if (gemCount(poor) < CYCLE_GEMS) {
    await ok(rich, 'inventory:drop', { bag: gemSlot(rich), count: CYCLE_GEMS - gemCount(poor) });
    await world.advance({ ticks: 1 });
    await ok(poor, 'inventory:pickUp', { entity: groundGem() });
    await world.advance({ ticks: 1 });
  }
  // Change the map: one drops a gem and the other picks it up (they take turns).
  const [dropper, finder] = cycle % 2 === 0 ? [ada, bob] : [bob, ada];
  await ok(dropper, 'inventory:drop', { bag: gemSlot(dropper), count: 1 });
  await world.advance({ ticks: 1 });
  await ok(finder, 'inventory:pickUp', { entity: groundGem() });
  // Both open the chest: the poorer player puts all their gems in, the richer one adds
  // a gem, and the poorer takes everything out again. One gem stays in for the next cycle.
  await world.advance({ ticks: 1 });
  const [storer, giver] = poorerFirst();
  const entity = chest();
  for (const bot of [storer, giver]) await ok(bot, 'inventory:openContainer', { entity });
  const held = gemSlot(storer);
  // None left (the last one was just dropped): the richer player's gem is all there is to take.
  const slot = held >= 0 ? held : (storer.self().get(Bag)?.slots.indexOf(null) ?? 0);
  if (held >= 0) await ok(storer, 'inventory:store', { entity, from: { bag: slot }, to: { container: 0 } });
  await world.advance({ ticks: 2 });
  await ok(giver, 'crash:chest', { entity });
  await world.advance({ ticks: 2 });
  await ok(storer, 'inventory:store', { entity, from: { container: 0 }, to: { bag: slot } });
  await ok(giver, 'crash:chest', { entity });
  await world.advance({ ticks: 1 });
  // Pay a gem for a wall; with three up, the poorer player takes the first down for its gem.
  const [richer, poorer] = gemCount(ada) >= gemCount(bob) ? [ada, bob] : [bob, ada];
  const up = wallsUp();
  const free = Array.from({ length: 10 }, (_, i) => 1 + ((cycle + i) % 10)).find((x) => !up.includes(x)) ?? 1;
  await ok(richer, 'crash:wall', { x: free });
  await world.advance({ ticks: 3 });
  if (up.length >= 2) await ok(poorer, 'crash:wall', { x: up[0] });
  // Bank a gem; the other player takes theirs out, so records come and go.
  await ok(dropper, 'crash:bank', { put: true });
  if (banked(finder) > 0) await ok(finder, 'crash:bank', { put: false });
  // Trade a gem for two coins, saved at once; the buyer alternates.
  const [buyer, seller] = cycle % 2 === 0 ? [ada, bob] : [bob, ada];
  await ok(ada, 'trade:request', { entity: id(bob) });
  await ok(bob, 'trade:answer', { entity: id(ada), accept: true });
  await world.advance({ ticks: 1 });
  await ok(buyer, 'trade:offer', { items: [], currency: 2 });
  await ok(seller, 'trade:offer', { items: [{ slot: gemSlot(seller), count: 1 }], currency: 0 });
  await ok(ada, 'trade:ready', {});
  await ok(bob, 'trade:ready', {});
  await ok(ada, 'trade:confirm', {});
  await ok(bob, 'trade:confirm', {});
  // ada drops a gem and logs out (saved at once); back in, she picks it up.
  await ok(ada, 'inventory:drop', { bag: gemSlot(ada), count: 1 });
  await world.advance({ ticks: 1 });
  ada.close();
  await world.advance({ ticks: 2 });
  ada = await world.bot('ada');
  await ok(ada, 'inventory:pickUp', { entity: groundGem() });
  await world.advance({ ticks: 5 });
}
