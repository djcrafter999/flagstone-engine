import type { EntityId } from '@flagstone-engine/schema';
import {
  defineComponent,
  defineEvent,
  defineIntent,
  defineModule,
  defineSystem,
  OK,
  PlayerControlled,
  reject,
} from '@flagstone-engine/sim';
import { asciiGame, startGame } from '@flagstone-engine/testkit';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { type CharacterInfo, defineServer } from '../src/module-host.ts';

const ROOM = ['#######', '#.....#', '#.....#', '#######'];

const Counter = defineComponent({
  id: 'counter:count',
  schema: z.strictObject({ n: z.number().int() }),
  version: 1,
  persist: true,
  sync: 'owner',
});
const Bump = defineIntent({ name: 'counter:bump', schema: z.strictObject({ by: z.number().int().min(1).max(10) }) });
const Bumped = defineEvent({
  name: 'counter:bumped',
  schema: z.strictObject({ entity: z.number(), n: z.number() }),
  broadcast: true,
});

const counterModule = defineModule({
  id: 'counter',
  version: '0.1.0',
  configSchema: z.strictObject({ start: z.number().int().default(0), max: z.number().int().default(100) }),
  components: { Counter },
  intents: { Bump },
  events: { Bumped },
});

interface CounterApi {
  value(n: number): number;
}

declare module '@flagstone-engine/sim' {
  interface ModuleApis {
    counter: CounterApi;
    doubler: { double(n: number): number };
  }
}

const counter = defineServer(counterModule, (ctx) => {
  ctx.onPlayerEnter((instance, entity) => {
    if (!instance.entities.has(entity, Counter)) instance.entities.set(entity, Counter, { n: ctx.config.start });
  });
  ctx.intent(Bump, (instance, entity, data) => {
    const c = instance.entities.get(entity, Counter);
    if (c === undefined) return reject('no_counter');
    const n = c.n + data.by;
    if (n > ctx.config.max) return reject('too_high');
    instance.entities.set(entity, Counter, { n });
    instance.events.emit(Bumped, { entity, n });
    return OK;
  });
  ctx.command({
    name: 'counter:total',
    role: 'admin',
    usage: '',
    description: 'Total of all counters bumped so far.',
    run: () => ({ ok: true, output: String(ctx.store.get('total') ?? 0) }),
  });
  ctx.on(Bumped, () => ctx.store.set('total', Number(ctx.store.get('total') ?? 0) + 1));
  return { value: (n: number) => n + ctx.config.start } satisfies CounterApi;
});

const doublerModule = defineModule({ id: 'doubler', version: '1.0.0', dependsOn: ['counter'] });
const ticks: number[] = [];
const doubler = defineServer(doublerModule, (ctx) => {
  const c = ctx.use('counter');
  ctx.system(defineSystem({ id: 'doubler:watch', every: 10, run: (instance) => ticks.push(instance.tick) }));
  return { double: (n: number) => c.value(n) * 2, hasCounter: ctx.has('counter'), hasOther: ctx.has('other') };
});

describe('module host', () => {
  it('sets modules up in dependency order and wires their registrations', async () => {
    const world = await startGame(
      asciiGame(ROOM, {
        config: {
          modules: [
            [doubler, {}],
            [counter, { start: 5 }],
          ],
        },
      }),
    );
    const { server } = world;
    expect(server.modules.enabled).toEqual([
      { id: 'counter', version: '0.1.0' },
      { id: 'doubler', version: '1.0.0' },
    ]);
    expect(server.modules.use('doubler')).toMatchObject({ hasCounter: true, hasOther: false });
    expect(server.modules.use('doubler').double(1)).toBe(12);

    const bot = await world.bot('ada');
    expect(bot.welcome?.modules).toEqual(server.modules.enabled);
    const entity = bot.self().id as EntityId;
    const instance = server.world.instances.list()[0];
    expect(instance?.entities.get(entity, Counter)).toEqual({ n: 5 });
    expect(instance?.entities.has(entity, PlayerControlled)).toBe(true);

    expect(await bot.intent('counter:bump', { by: 3 })).toEqual({ ok: true });
    expect(await bot.intent('counter:bump', { by: 99 })).toMatchObject({ ok: false, code: 'invalid_data' });
    expect(instance?.entities.get(entity, Counter)).toEqual({ n: 8 });
    expect(bot.events().map((e) => e.name)).toContain('counter:bumped');
    expect(server.runCommand('counter:total', { accountId: null, name: 'console', role: 'admin' })).toMatchObject({
      ok: true,
      output: '1',
    });
    await world.advance({ ticks: 20 });
    expect(ticks.length).toBeGreaterThanOrEqual(2);
    expect(ticks.every((t) => t % 10 === 0)).toBe(true);
    world.close();
  });

  it('a guard for one intent gets its validated data, after the guards for every intent', async () => {
    const seen: string[] = [];
    let closed = false;
    const guarded = defineServer(
      defineModule({ id: 'guarded', version: '1.0.0', dependsOn: ['counter'] }),
      (ctx): Record<string, never> => {
        ctx.guard(Bump, (instance, entity, data) => {
          seen.push(`bump ${data.by} ${instance.entities.exists(entity)}`);
          return data.by === 7 ? 'not_seven' : undefined;
        });
        ctx.guard((_instance, _entity, intent) => {
          if (intent !== 'counter:bump') return undefined;
          seen.push('any');
          return closed ? 'closed' : undefined;
        });
        return {};
      },
    );
    const world = await startGame(
      asciiGame(ROOM, {
        config: {
          modules: [
            [counter, {}],
            [guarded, {}],
          ],
        },
      }),
    );
    const bot = await world.bot('ada');
    const n = () => world.instance()?.entities.get(bot.self().id as EntityId, Counter)?.n;
    expect(await bot.intent('counter:bump', { by: 3 })).toEqual({ ok: true });
    expect(await bot.intent('counter:bump', { by: 7 })).toEqual({ ok: false, code: 'not_seven' });
    expect(n()).toBe(3);
    // Bad data never reaches the guard for the intent.
    expect(await bot.intent('counter:bump', { by: 'x' })).toEqual({ ok: false, code: 'invalid_data' });
    // A guard for every intent answers first, as before.
    closed = true;
    expect(await bot.intent('counter:bump', { by: 'x' })).toEqual({ ok: false, code: 'closed' });
    expect(await bot.intent('counter:bump', { by: 7 })).toEqual({ ok: false, code: 'closed' });
    expect(seen).toEqual(['any', 'bump 3 true', 'any', 'bump 7 true', 'any', 'any', 'any']);
    world.close();
  });

  it('a player command can have a short alias, and a clash stops the start (#151)', async () => {
    const planner = (id: string) =>
      defineServer(defineModule({ id, version: '1.0.0' }), (ctx): Record<string, never> => {
        ctx.command({
          name: `${id}:plan`,
          aliases: ['plan'],
          role: 'player',
          usage: '<text...>',
          description: 'Posts your plan.',
          run: (args, actor) => ({ ok: true, output: `${actor.name}: ${args.join(' ')}` }),
        });
        return {};
      });
    const world = await startGame(asciiGame(ROOM, { config: { modules: [[planner('loop'), {}]] } }));
    const ada = await world.bot('ada');
    const answer = { ok: true, output: 'ada: Bridge at noon' };
    expect(await ada.command('/plan Bridge at noon')).toEqual(answer);
    expect(await ada.command('/loop:plan Bridge at noon')).toEqual(answer);
    expect((await ada.command('/help')).output).toBe('loop:plan <text...> - Posts your plan. (/plan)');
    expect(world.storage.listAudit().map((e) => e.command)).toEqual(['loop:plan', 'loop:plan']);
    world.close();

    const modules = [
      [planner('loop'), {}],
      [planner('other'), {}],
    ];
    await expect(startGame(asciiGame(ROOM, { config: { modules } }))).rejects.toThrow(
      "Command 'other:plan' has the alias 'plan', which the command 'loop:plan' already uses.",
    );
  });

  it('ctx.character finds a character by ID or name, in the world or not', async () => {
    let find: ((idOrName: string) => CharacterInfo | undefined) | undefined;
    const finder = defineServer(defineModule({ id: 'finder', version: '1.0.0' }), (ctx) => {
      find = ctx.character;
    });
    const world = await startGame(
      asciiGame(ROOM, { config: { modules: [[finder, {}]], server: { lingerMs: 0 }, startPosition: { x: 1, y: 1 } } }),
    );
    const ada = await world.bot('Ada');
    const id = `char:${world.server.players()[0]?.characterId}`;
    expect(find?.('ada')).toEqual({ id, name: 'Ada', entity: ada.self().id });
    expect(find?.(id)).toEqual({ id, name: 'Ada', entity: ada.self().id });
    ada.close();
    await world.advance({ ticks: 2 });
    expect(find?.('ADA')).toEqual({ id, name: 'Ada', entity: null });
    world.restart();
    expect(find?.(id)).toEqual({ id, name: 'Ada', entity: null });
    for (const nobody of ['bob', 'char:99', 'char:', 'char:1x', '1', '']) expect(find?.(nobody)).toBeUndefined();
    world.close();
  });

  it('a guard that throws refuses the intent', async () => {
    const guarded = defineServer(
      defineModule({ id: 'guarded', version: '1.0.0', dependsOn: ['counter'] }),
      (ctx): Record<string, never> => {
        ctx.world.intents.guard((_instance, intent) => {
          if (intent.name !== 'counter:bump') return undefined;
          const { by } = intent.data as { by: number };
          return by.toFixed() === '2' ? reject('not_two') : undefined;
        });
        ctx.guard((_instance, _entity, intent) => {
          if (intent === 'core:moveTo') throw new Error('by name');
          return undefined;
        });
        ctx.guard(Bump, (_instance, _entity, { by }) => {
          if (by === 7) throw new Error('seven');
          return undefined;
        });
        return {};
      },
    );
    const world = await startGame(
      asciiGame(ROOM, {
        config: {
          modules: [
            [counter, {}],
            [guarded, {}],
          ],
        },
      }),
    );
    const failed: string[] = [];
    world.server.world.intents.onGuardFailed(({ intent, error }) =>
      failed.push(`${intent} ${error instanceof Error ? error.name : ''}`),
    );
    const [bot, other] = [await world.bot('ada'), await world.bot('ben')];
    const n = () => world.instance()?.entities.get(bot.self().id as EntityId, Counter)?.n;
    for (const data of [null, 'x', [], {}, { by: 'x' }, { by: null }])
      expect(await bot.intent('counter:bump', data)).toEqual({ ok: false, code: 'invalid_data' });
    expect(failed).toEqual(Array.from({ length: 6 }, () => 'counter:bump TypeError'));
    // With good data the guard's own error refuses the intent: nothing gets past a broken guard.
    expect(await bot.intent('counter:bump', { by: 7 })).toEqual({ ok: false, code: 'guard_failed' });
    expect(await bot.intent('core:moveTo', { x: 2, y: 2, floor: 0 })).toEqual({ ok: false, code: 'guard_failed' });
    expect(n()).toBe(0);
    expect(await bot.intent('counter:bump', { by: 2 })).toEqual({ ok: false, code: 'not_two' });
    expect(await other.intent('counter:bump', { by: 3 })).toEqual({ ok: true });
    expect(await bot.intent('counter:bump', { by: 3 })).toEqual({ ok: true });
    expect(n()).toBe(3);
    world.close();
  });

  it('refuses to boot with problems in the module list', async () => {
    await expect(startGame(asciiGame(ROOM, { config: { modules: [[doubler, {}]] } }))).rejects.toThrow(/TW1202/);
    await expect(startGame(asciiGame(ROOM, { config: { modules: [[counter, { max: 'x' }]] } }))).rejects.toThrow(
      /TW1204/,
    );
  });

  it('refuses a module that uses an undeclared module', async () => {
    const sneaky = defineServer(defineModule({ id: 'sneaky', version: '1' }), (ctx) => ctx.use('counter'));
    await expect(
      startGame(
        asciiGame(ROOM, {
          config: {
            modules: [
              [counter, {}],
              [sneaky, {}],
            ],
          },
        }),
      ),
    ).rejects.toThrow(/without declaring it/);
  });
});
