import type { EntityId } from '@flagstone-engine/schema';
import { describe, expect, it } from 'vitest';
import { createWorld, DirectionSchema, defineSystem, spawnCharacter } from '../src/index.ts';
import { asciiGame, START_MAP } from './fixture.ts';

const ROWS = [
  '################',
  '#..............#',
  '#..####........#',
  '#..............#',
  '#.......###....#',
  '#..............#',
  '#..............#',
  '################',
];
const DIRS = DirectionSchema.options.slice(0, 4);

/** Runs 1,000 ticks of eight wanderers whose intents come from world.rng; returns the hash after every tick. */
function run(seed: number): string[] {
  const game = asciiGame(ROWS);
  const world = createWorld({ project: game, seed });
  const instance = world.instance(START_MAP);
  if (instance === undefined) throw new Error('no instance');
  const ids: EntityId[] = [];
  for (let i = 0; i < 8; i++) {
    const id = spawnCharacter(instance, {
      name: `w${i}`,
      characterId: `c${i}`,
      spriteId: 'test:hero',
      speedMs: 150,
      near: { x: 1 + i, y: 1, floor: 0 },
    });
    if (id !== null) ids.push(id);
  }
  let seq = 0;
  world.registerSystem(
    defineSystem({
      id: 'test:wander',
      before: ['core:movement'],
      run(inst) {
        for (const id of ids) {
          const roll = inst.rng.int(0, 9);
          if (roll < 4) inst.queueIntent({ entity: id, seq: ++seq, name: 'core:step', data: { dir: DIRS[roll] } });
          else if (roll === 9)
            inst.queueIntent({
              entity: id,
              seq: ++seq,
              name: 'core:moveTo',
              data: { x: inst.rng.int(1, 14), y: inst.rng.int(1, 6) },
            });
        }
      },
    }),
  );
  const hashes: string[] = [];
  for (let t = 0; t < 1000; t++) {
    world.step();
    hashes.push(world.hash());
  }
  return hashes;
}

describe('determinism (M1 acceptance)', () => {
  it('same seed and intents give identical world hashes over 1,000 ticks', () => {
    const a = run(1234);
    const b = run(1234);
    expect(a).toHaveLength(1000);
    expect(a).toEqual(b);
  });

  it('a different seed gives a different world', () => {
    expect(run(1234).at(-1)).not.toBe(run(4321).at(-1));
  });
});
