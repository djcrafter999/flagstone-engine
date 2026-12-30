import { describe, expect, it } from 'vitest';
import {
  applyOps,
  fileText,
  getTile,
  jsonSchemas,
  lineOfPointer,
  loadProject,
  MapBuilder,
  type Project,
  validateProject,
} from '../src/index.ts';
import { sourceFiles, toSource } from './project-fixture.ts';

function load(mutate?: (spec: ReturnType<typeof sourceFiles>) => void): { project: Project; codes: string[] } {
  const spec = sourceFiles();
  mutate?.(spec);
  const loaded = loadProject(toSource(spec));
  if (loaded.project === null) throw new Error(JSON.stringify(loaded.problems));
  const problems = [...loaded.problems, ...validateProject(loaded.project)];
  return { project: loaded.project, codes: problems.map((p) => p.code) };
}

describe('lineOfPointer', () => {
  it('finds the line of nested values', () => {
    const text = '{\n  "a": 1,\n  "b": [\n    {"c": 2},\n    {"c": 3}\n  ]\n}';
    expect(lineOfPointer(text, '/a')).toBe(2);
    expect(lineOfPointer(text, '/b/1/c')).toBe(5);
    expect(lineOfPointer(text, '/b/7')).toBeUndefined();
  });
});

describe('loadProject + validateProject', () => {
  it('loads a valid project without problems', () => {
    const { project, codes } = load();
    expect(codes).toEqual([]);
    const town = project.maps.get('demo:town');
    expect(town && getTile(town, 0, 'ground', 5, 5)).toBe(2);
    expect(town && getTile(town, 1, 'ground', 6, 6)).toBe(0);
    expect(project.tilesets.get('demo:terrain')?.imagePath).toBe('content/tilesets/terrain.png');
  });

  it('reports bad JSON with a line number', () => {
    const spec = sourceFiles();
    const files = toSource(spec).files as Map<string, string>;
    files.set('content/maps/cave/map.json', '{\n  "width": 10,\n  "height" 10\n}');
    const loaded = loadProject({ ...toSource(spec), files });
    expect(loaded.problems[0]).toMatchObject({ code: 'TW1012', file: 'content/maps/cave/map.json', line: 3 });
  });

  it('reports schema problems with the pointer and line', () => {
    const spec = sourceFiles();
    (spec.files['content/maps/cave/map.json'] as Record<string, unknown>).width = -3;
    const loaded = loadProject(toSource(spec));
    expect(loaded.problems[0]).toMatchObject({ code: 'TW1001', path: '/width', line: 2 });
  });

  it('suggests the nearest ID for unknown references', () => {
    const spec = sourceFiles();
    (spec.files['content/maps/cave/map.json'] as Record<string, unknown>).tilesets = ['demo:terain'];
    const loaded = loadProject(toSource(spec));
    const problems = validateProject(loaded.project as Project);
    expect(problems[0]).toMatchObject({ code: 'TW1003', path: '/tilesets/0', fix: "Did you mean 'demo:terrain'?" });
  });

  it('accepts only instance policies that the core or an enabled module provides', () => {
    const spec = sourceFiles();
    (spec.files['content/maps/cave/map.json'] as Record<string, unknown>).instancePolicy = 'perPary';
    const project = loadProject(toSource(spec)).project as Project;
    // perParty's module is not enabled: a warning, the map runs shared.
    expect(validateProject(project)).toMatchObject([
      { code: 'TW1075', severity: 'warning', file: 'content/maps/cave/map.json', path: '/instancePolicy' },
    ]);
    const known = new Set(['shared', 'perParty', 'perPlayer']);
    expect(validateProject(project, { instancePolicies: known })[0]).toMatchObject({
      severity: 'error',
      fix: "Did you mean 'perParty'?",
    });
    (spec.files['content/maps/cave/map.json'] as Record<string, unknown>).instancePolicy = 'perParty';
    expect(validateProject(loadProject(toSource(spec)).project as Project, { instancePolicies: known })).toEqual([]);
  });

  it('warns when screens show more tiles than players see', () => {
    const check = (config: Record<string, unknown>) => {
      const spec = sourceFiles();
      Object.assign(spec.config, config);
      const loaded = loadProject(toSource(spec));
      expect(loaded.problems).toEqual([]);
      return validateProject(loaded.project as Project);
    };
    expect(check({ viewRadius: 16, minTiles: { across: 33 } })).toEqual([]);
    expect(check({ viewRadius: 16, minTiles: { across: 40, down: 22 } })).toMatchObject([
      {
        code: 'TW1079',
        severity: 'warning',
        path: '/minTiles/across',
        fix: 'Set viewRadius to 20 or more, or lower minTiles.across to 33.',
      },
    ]);
    expect(check({ viewRadius: 20, minTiles: { across: 40, down: 22 } })).toEqual([]);
    // A game that leaves minTiles out gets no warning, whatever its radius.
    expect(check({ viewRadius: 4 })).toEqual([]);
  });

  it('reports a start on a blocked tile and stairs to a missing floor', () => {
    const { codes } = load((s) => {
      s.config.startPosition = { x: 5, y: 5 };
      (s.files['content/maps/town/entities.json'] as Record<string, unknown>[])[0] = {
        id: 'up',
        type: 'stairs',
        x: 3,
        y: 3,
        props: { to: { floor: 4 } },
      };
    });
    expect(codes).toEqual(['TW1021', 'TW1027']);
  });
});

describe('edit operations', () => {
  it('apply, invert and touch the right files', () => {
    const { project } = load();
    const town = project.maps.get('demo:town');
    if (town === undefined) throw new Error('no town');
    const result = applyOps(project, [
      { op: 'setTiles', mapId: 'demo:town', floor: 1, layer: 'ground', cells: [{ x: 33, y: 0, tile: 2 }] },
      {
        op: 'addEntity',
        mapId: 'demo:town',
        entity: { id: 'down', type: 'stairs', x: 3, y: 3, floor: 1, props: { to: { floor: 0 } } },
      },
    ]);
    if (!result.ok) throw new Error(JSON.stringify(result.problems));
    expect(result.touched).toEqual(['content/maps/town/chunks/1/1_0.json', 'content/maps/town/entities.json']);
    expect(getTile(town, 1, 'ground', 33, 0)).toBe(2);
    expect(fileText(project, 'content/maps/town/chunks/1/1_0.json')?.split('\n')[3]).toBe(
      `      [${[0, 2, ...new Array<number>(30).fill(0)].join(',')}],`,
    );
    const undo = applyOps(project, result.inverse);
    expect(undo.ok).toBe(true);
    expect(getTile(town, 1, 'ground', 33, 0)).toBe(0);
    expect(town.entities.map((e) => e.id)).toEqual(['up', 'to_cave', 'start']);
    expect(fileText(project, 'content/maps/town/chunks/1/1_0.json')).toBeNull();
  });

  it('rejects invalid operations and changes nothing', () => {
    const { project } = load();
    const town = project.maps.get('demo:town');
    const result = applyOps(project, [
      { op: 'setTiles', mapId: 'demo:town', floor: 0, layer: 'ground', cells: [{ x: 0, y: 0, tile: 3 }] },
      { op: 'setTiles', mapId: 'demo:town', floor: 0, layer: 'ground', cells: [{ x: 0, y: 0, tile: 99 }] },
    ]);
    expect(result).toMatchObject({ ok: false, problems: [{ code: 'TW1004', path: '/1/cells/0/tile' }] });
    expect(town && getTile(town, 0, 'ground', 0, 0)).toBe(1);
    expect(applyOps(project, [{ op: 'removeContent', type: 'tilesets', id: 'demo:terrain' }])).toMatchObject({
      ok: false,
      problems: [{ code: 'TW1043' }],
    });
    expect(
      applyOps(project, [{ op: 'addEntity', mapId: 'demo:town', entity: { id: 'x', type: 'portl', x: 1, y: 1 } }]),
    ).toMatchObject({
      ok: false,
      problems: [{ code: 'TW1017', fix: "Did you mean 'portal'?" }],
    });
  });

  it('removes and restores a whole map', () => {
    const { project } = load();
    const removed = applyOps(project, [{ op: 'removeContent', type: 'maps', id: 'demo:town' }]);
    if (!removed.ok) throw new Error('remove failed');
    expect(project.maps.has('demo:town')).toBe(false);
    expect(removed.touched).toContain('content/maps/town/chunks/0/0_0.json');
    expect(applyOps(project, removed.inverse).ok).toBe(true);
    const town = project.maps.get('demo:town');
    expect(town && getTile(town, 0, 'ground', 5, 5)).toBe(2);
    expect(town?.entities).toHaveLength(3);
  });
});

describe('MapBuilder', () => {
  it('builds a map with rooms, lines, stamps and entities, and undoes it', () => {
    const { project } = load();
    const b = new MapBuilder(project);
    const m = b.newMap('field', { width: 20, height: 12, tilesets: ['demo:terrain'] });
    m.fill('demo:terrain/0').room(2, 2, 6, 5, {
      floor: 'demo:terrain/2',
      wall: 'demo:terrain/1',
      doors: [{ x: 4, y: 6 }],
    });
    m.line(10, 0, 10, 11, 2).stamp('hut', 14, 3).place({ id: 'start', type: 'spawn_point', x: 1, y: 1 });
    expect(m.get(2, 2)).toBe(2);
    expect(m.get(4, 6)).toBe(3);
    expect(m.blocked(2, 2)).toBe(true);
    expect(m.blocked(4, 6)).toBe(false);
    expect(m.get(15, 4)).toBe(1); // hut middle bottom is prefab tile 1 = terrain/0 = gid 1
    m.floodFill(0, 0, 'demo:terrain/3');
    expect(m.get(0, 11)).toBe(4);
    expect(m.get(19, 11)).toBe(1); // the line at x=10 stops the flood fill
    expect(m.get(3, 3)).toBe(3);
    expect(validateProject(project)).toEqual([]);
    expect([...b.touched]).toContain('content/maps/field/map.json');
    expect(applyOps(project, b.inverse).ok).toBe(true);
    expect(project.maps.has('demo:field')).toBe(false);
  });

  it('scatters deterministically', () => {
    const a = load().project;
    const b = load().project;
    new MapBuilder(a).map('cave').scatter(2, { count: 10, seed: 7 });
    new MapBuilder(b).map('cave').scatter(2, { count: 10, seed: 7 });
    expect(fileText(a, 'content/maps/cave/chunks/0/0_0.json')).toBe(fileText(b, 'content/maps/cave/chunks/0/0_0.json'));
  });
});

describe('jsonSchemas', () => {
  it('exports a JSON Schema per core file format', () => {
    const schemas = jsonSchemas();
    expect(Object.keys(schemas).sort()).toEqual([
      'chunk.schema.json',
      'config.schema.json',
      'entities.schema.json',
      'map.schema.json',
      'prefab.schema.json',
      'sprite.schema.json',
      'tileset.schema.json',
    ]);
    expect(schemas['map.schema.json']).toMatchObject({ type: 'object', required: expect.arrayContaining(['width']) });
  });
});
