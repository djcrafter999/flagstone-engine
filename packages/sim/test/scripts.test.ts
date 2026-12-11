import type { EntityId } from '@flagstone-engine/schema';
import { describe, expect, it } from 'vitest';
import { createWorld, defineScript, isScriptDef, Name, spawnCharacter } from '../src/index.ts';
import { asciiGame, START_MAP } from './fixture.ts';

describe('scripts', () => {
  it('a trigger runs its onEnter script with the entity and trigger', () => {
    const calls: unknown[] = [];
    const hello = defineScript<{ entity: EntityId; trigger: string }>('test:hello', (ctx, args) => {
      calls.push({ ...args, tick: ctx.tick, stats: ctx.has('stats') });
      ctx.instance.entities.set(args.entity, Name, { name: 'greeted' });
    });
    expect(isScriptDef(hello)).toBe(true);
    const project = asciiGame(['#####', '#...#', '#####'], {
      entities: [{ id: 'mat', type: 'trigger', x: 2, y: 1, props: { onEnter: 'test:hello' } }],
    });
    const world = createWorld({ project, seed: 1 });
    world.scripts.register(hello);
    expect(() => world.scripts.register(hello)).toThrow(/twice/);
    const instance = world.instance(START_MAP);
    if (instance === undefined) throw new Error('no instance');
    const id = spawnCharacter(instance, {
      name: 'a',
      characterId: 'c',
      spriteId: 'test:hero',
      speedMs: 50,
      near: { x: 1, y: 1, floor: 0 },
    });
    if (id === null) throw new Error('no room');
    instance.queueIntent({ entity: id, seq: 1, name: 'core:step', data: { dir: 'east' } });
    for (let i = 0; i < 5; i++) world.step();
    expect(calls).toEqual([{ entity: id, trigger: 'mat', tick: expect.any(Number), stats: false }]);
    expect(instance.entities.get(id, Name)).toEqual({ name: 'greeted' });
  });
});
