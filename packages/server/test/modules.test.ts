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
import { defineServer } from '../src/module-host.ts';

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
