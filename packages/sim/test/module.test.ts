import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { defineComponent, defineIntent, defineModule, resolveModules } from '../src/index.ts';

const a = defineModule({ id: 'a', version: '1.0.0' });
const b = defineModule({ id: 'b', version: '1.0.0', dependsOn: ['a'] });
const c = defineModule({ id: 'c', version: '1.0.0', optionalDependsOn: ['b', 'z'] });
const resolve = (entries: readonly unknown[]) => resolveModules(entries, 'test:part', 'flagstone.config.ts');
const ids = (entries: readonly unknown[]) => resolve(entries).modules.map((m) => m.def.id);

describe('resolveModules', () => {
  it('orders modules after their hard and optional dependencies', () => {
    expect(ids([[c], [b], [a]])).toEqual(['a', 'b', 'c']);
    expect(ids([[c], [a]])).toEqual(['c', 'a']);
    expect(resolve([[c], [b], [a]]).problems).toEqual([]);
  });

  it('reports a missing hard dependency where it is listed', () => {
    expect(resolve([[c], [b]]).problems).toEqual([
      expect.objectContaining({ code: 'TW1202', path: '/modules/1', file: 'flagstone.config.ts' }),
    ]);
  });

  it('reports cycles', () => {
    const x = defineModule({ id: 'x', version: '1', dependsOn: ['y'] });
    const y = defineModule({ id: 'y', version: '1', dependsOn: ['x'] });
    expect(resolve([[x], [y]]).problems.map((p) => p.code)).toEqual(['TW1203']);
  });

  it('validates config with the module schema and fills defaults', () => {
    const m = defineModule({
      id: 'm',
      version: '1',
      configSchema: z.strictObject({ slots: z.number().int().min(1).default(20) }),
    });
    expect(resolve([[m]]).modules[0]?.config).toEqual({ slots: 20 });
    expect(resolve([[m, { slots: 0 }]]).problems).toEqual([
      expect.objectContaining({ code: 'TW1204', path: '/modules/0/1/slots' }),
    ]);
  });

  it('rejects non-modules, duplicates and names outside the namespace', () => {
    expect(resolve([[{}], [a], [a]]).problems.map((p) => [p.code, p.path])).toEqual([
      ['TW1200', '/modules/0'],
      ['TW1201', '/modules/2'],
    ]);
    const bad = defineModule({
      id: 'bad',
      version: '1',
      components: {
        Hp: defineComponent({ id: 'hp', schema: z.number(), version: 1, persist: false, sync: 'none' }),
      },
      intents: { Go: defineIntent({ name: 'bad:go', schema: z.null() }) },
    });
    expect(resolve([[bad]]).problems.map((p) => p.code)).toEqual(['TW1205']);
  });

  it('accepts the part this runtime wants and keeps it', () => {
    const part = { kind: 'test:part', def: a, extra: 1 };
    const other = { kind: 'other:part', def: b };
    const r = resolve([[part], [other]]);
    expect(r.problems).toEqual([]);
    expect(r.modules.map((m) => m.part)).toEqual([part, undefined]);
  });
});
