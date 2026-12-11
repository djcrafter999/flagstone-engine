import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  applyOps,
  CORE_ENTITY_TYPES,
  fileText,
  findRefs,
  loadProject,
  ref,
  scriptRef,
  validateProject,
} from '../src/index.ts';
import { sourceFiles, toSource } from './project-fixture.ts';

const Item = z.strictObject({
  name: z.string(),
  sprite: ref('sprites').optional(),
  onUse: scriptRef().optional(),
  upgrades: z.array(z.strictObject({ to: ref('items'), cost: z.number() })).default([]),
});
const Spawner = z.strictObject({ npc: ref('items'), count: z.number().int().default(1) });
const contentTypes = { items: Item };

function load(files: Record<string, unknown>, entities: readonly unknown[] = []) {
  const spec = sourceFiles();
  const existing = spec.files['content/maps/town/entities.json'];
  spec.files = {
    ...spec.files,
    ...files,
    'content/maps/town/entities.json': [...(Array.isArray(existing) ? existing : []), ...entities],
  };
  const loaded = loadProject(toSource(spec), { contentTypes });
  if (loaded.project === null) throw new Error('no project');
  const problems = [
    ...loaded.problems,
    ...validateProject(loaded.project, {
      contentTypes,
      entityTypes: { ...CORE_ENTITY_TYPES, spawner: Spawner },
      scripts: new Set(['demo:drink']),
    }),
  ];
  return { project: loaded.project, problems };
}

describe('findRefs', () => {
  it('finds references through wrappers, arrays and unions', () => {
    const schema = z.strictObject({
      a: ref('items'),
      b: z.array(ref('npcs')).optional(),
      c: z.union([z.strictObject({ kind: z.literal('x'), s: scriptRef() }), z.number()]),
      d: z.record(z.string(), ref('items')),
    });
    const value = schema.parse({ a: 'g:a', b: ['g:n'], c: { kind: 'x', s: 'g:s' }, d: { k: 'g:d' } });
    expect(findRefs(schema, value)).toEqual([
      { type: 'items', id: 'g:a', path: '/a' },
      { type: 'npcs', id: 'g:n', path: '/b/0' },
      { type: 'scripts', id: 'g:s', path: '/c/s' },
      { type: 'items', id: 'g:d', path: '/d/k' },
    ]);
  });
});

describe('module content types', () => {
  it('loads one object per file and arrays of objects with ids', () => {
    const { project, problems } = load({
      'content/items/potion.json': { $schema: 'x', name: 'Potion', onUse: 'demo:drink' },
      'content/items/bulk.json': [
        { id: 'stick', name: 'Stick', upgrades: [{ to: 'demo:potion', cost: 2 }] },
        { id: 'other:rock', name: 'Rock' },
      ],
    });
    expect(problems.filter((p) => p.severity === 'error')).toEqual([]);
    expect([...(project.content.get('items')?.keys() ?? [])].sort()).toEqual([
      'demo:potion',
      'demo:stick',
      'other:rock',
    ]);
    expect(project.content.get('items')?.get('demo:stick')).toMatchObject({
      file: 'content/items/bulk.json',
      path: '/0',
      value: { name: 'Stick', upgrades: [{ to: 'demo:potion', cost: 2 }] },
    });
  });

  it('reports bad objects, ID clashes and unknown folders with codes and lines', () => {
    const { problems } = load({
      'content/items/potion.json': { id: 'demo:other', name: 'P' },
      'content/items/a.json': [{ name: 'no id' }, { id: 'b', name: 3 }, { id: 'c', name: 'C' }, { id: 'c', name: 'D' }],
      'content/widgets/w.json': {},
    });
    expect(problems.map((p) => [p.code, p.file, p.path])).toEqual(
      expect.arrayContaining([
        ['TW1210', 'content/items/potion.json', '/id'],
        ['TW1210', 'content/items/a.json', '/0/id'],
        ['TW1001', 'content/items/a.json', '/1/name'],
        ['TW1214', 'content/items/a.json', '/3'],
        ['TW1211', 'content/widgets/w.json', '/'],
      ]),
    );
    expect(problems.find((p) => p.code === 'TW1001')?.line).toBeGreaterThan(1);
  });

  it('checks references in content and in placed entity props', () => {
    const { problems } = load(
      {
        'content/items/potion.json': { name: 'Potion', sprite: 'demo:nope', onUse: 'demo:drnk' },
        'content/items/stick.json': { name: 'Stick', upgrades: [{ to: 'demo:potoin', cost: 1 }] },
      },
      [{ id: 'sp', type: 'spawner', x: 1, y: 1, props: { npc: 'demo:stik' } }],
    );
    const refs = problems.filter((p) => p.code === 'TW1212' || p.code === 'TW1213');
    expect(refs.map((p) => [p.code, p.file, p.path])).toEqual([
      ['TW1212', 'content/items/potion.json', '/sprite'],
      ['TW1213', 'content/items/potion.json', '/onUse'],
      ['TW1212', 'content/items/stick.json', '/upgrades/0/to'],
      ['TW1212', 'content/maps/town/entities.json', '/3/props/npc'],
    ]);
    expect(refs[1]?.fix).toContain('demo:drink');
    expect(refs[2]?.fix).toContain('demo:potion');
  });
});

describe('edit operations on module content', () => {
  const files = {
    'content/items/potion.json': { $schema: 'x', name: 'Potion' },
    'content/items/bulk.json': [
      { id: 'stick', name: 'Stick' },
      { id: 'other:rock', name: 'Rock' },
      { id: 'leaf', name: 'Leaf' },
    ],
  };
  const text = (project: ReturnType<typeof load>['project'], path: string): unknown => {
    const t = fileText(project, path);
    return t === null ? null : JSON.parse(t);
  };

  it('creates an object in its own file, and undo removes it', () => {
    const { project } = load(files);
    const result = applyOps(
      project,
      [{ op: 'putContent', type: 'items', id: 'demo:sword', value: { name: 'Sword' } }],
      {
        contentTypes,
      },
    );
    expect(result).toMatchObject({ ok: true, touched: ['content/items/sword.json'] });
    expect(project.content.get('items')?.get('demo:sword')?.value).toEqual({ name: 'Sword', upgrades: [] });
    expect(text(project, 'content/items/sword.json')).toEqual({ name: 'Sword' });
    if (!result.ok) return;
    applyOps(project, result.inverse, { contentTypes });
    expect(project.content.get('items')?.has('demo:sword')).toBe(false);
    expect(text(project, 'content/items/sword.json')).toBeNull();
  });

  it('edits an object where it lives, keeping $schema and array ids', () => {
    const { project } = load(files);
    const r1 = applyOps(project, [{ op: 'putContent', type: 'items', id: 'demo:potion', value: { name: 'Big' } }], {
      contentTypes,
    });
    expect(r1).toMatchObject({ ok: true, touched: ['content/items/potion.json'] });
    expect(text(project, 'content/items/potion.json')).toEqual({ $schema: 'x', name: 'Big' });
    const r2 = applyOps(project, [{ op: 'putContent', type: 'items', id: 'other:rock', value: { name: 'Stone' } }], {
      contentTypes,
    });
    expect(r2).toMatchObject({ ok: true, touched: ['content/items/bulk.json'] });
    expect(text(project, 'content/items/bulk.json')).toEqual([
      { id: 'stick', name: 'Stick' },
      { id: 'other:rock', name: 'Stone' },
      { id: 'leaf', name: 'Leaf' },
    ]);
    if (r2.ok) applyOps(project, r2.inverse, { contentTypes });
    expect(text(project, 'content/items/bulk.json')).toEqual(files['content/items/bulk.json']);
  });

  it('removes an object from an array file, and undo puts it back in place', () => {
    const { project } = load(files);
    const result = applyOps(project, [{ op: 'removeContent', type: 'items', id: 'other:rock' }], { contentTypes });
    expect(text(project, 'content/items/bulk.json')).toEqual([
      { id: 'stick', name: 'Stick' },
      { id: 'leaf', name: 'Leaf' },
    ]);
    expect(project.content.get('items')?.get('demo:leaf')?.path).toBe('/1');
    if (!result.ok) throw new Error('remove failed');
    expect(result.inverse).toEqual([
      {
        op: 'putContent',
        type: 'items',
        id: 'other:rock',
        value: { id: 'other:rock', name: 'Rock' },
        into: { file: 'content/items/bulk.json', index: 1 },
      },
    ]);
    applyOps(project, result.inverse, { contentTypes });
    expect(text(project, 'content/items/bulk.json')).toEqual(files['content/items/bulk.json']);
    expect(project.content.get('items')?.get('demo:leaf')?.path).toBe('/2');
  });

  it('refuses invalid values, unknown types, taken files and broken array files', () => {
    const { project } = load({
      ...files,
      'content/items/mixed.json': [{ id: 'ok', name: 'Ok' }, { id: 'bad' }],
    });
    const put = (type: string, id: string, value: unknown) =>
      applyOps(project, [{ op: 'putContent', type, id, value }], { contentTypes });
    expect(put('items', 'demo:x', { name: 3 })).toMatchObject({
      ok: false,
      problems: [{ code: 'TW1001', path: '/0/value/name' }],
    });
    expect(put('spells', 'demo:x', {})).toMatchObject({ ok: false, problems: [{ code: 'TW1049' }] });
    expect(put('items', 'demo:bulk', { name: 'B' })).toMatchObject({ ok: false, problems: [{ code: 'TW1046' }] });
    expect(put('items', 'demo:ok', { name: 'B' })).toMatchObject({ ok: false, problems: [{ code: 'TW1038' }] });
    expect(
      applyOps(project, [{ op: 'removeContent', type: 'items', id: 'demo:nope' }], { contentTypes }),
    ).toMatchObject({ ok: false, problems: [{ code: 'TW1042' }] });
  });
});
