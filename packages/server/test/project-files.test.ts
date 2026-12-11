import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { applyOps, getTile } from '@flagstone-engine/schema';
import { demoGameSpec, fakePng, writeGameFolder } from '@flagstone-engine/testkit';
import { describe, expect, it } from 'vitest';
import { openProject, pngSize, writeProjectFiles } from '../src/index.ts';

describe('project files', () => {
  it('reads PNG sizes from the header', () => {
    expect(pngSize(fakePng(64, 32))).toEqual({ width: 64, height: 32 });
    expect(pngSize(new Uint8Array(40))).toBeNull();
  });

  it('opens a game folder, applies operations and writes only touched files', async () => {
    const dir = writeGameFolder(demoGameSpec());
    const opened = await openProject(dir);
    expect(opened.problems).toEqual([]);
    const project = opened.project;
    if (project === null) throw new Error('no project');
    const untouched = readFileSync(join(dir, 'content/maps/town/entities.json'), 'utf8');

    const result = applyOps(project, [
      { op: 'setTiles', mapId: 'demo:town', floor: 0, layer: 'ground', cells: [{ x: 1, y: 1, tile: 2 }] },
    ]);
    if (!result.ok) throw new Error('apply failed');
    const files = writeProjectFiles(dir, project, result.touched);
    expect(files).toEqual({ written: ['content/maps/town/chunks/0/0_0.json'], deleted: [] });
    expect(readFileSync(join(dir, 'content/maps/town/entities.json'), 'utf8')).toBe(untouched);

    const again = await openProject(dir);
    const town = again.project?.maps.get('demo:town');
    expect(town && getTile(town, 0, 'ground', 1, 1)).toBe(2);
  });

  it('deletes files whose content is gone', async () => {
    const dir = writeGameFolder(demoGameSpec());
    const { project } = await openProject(dir);
    if (project === null) throw new Error('no project');
    const result = applyOps(project, [{ op: 'removeContent', type: 'prefabs', id: 'demo:hut' }]);
    if (!result.ok) throw new Error('apply failed');
    expect(writeProjectFiles(dir, project, result.touched).deleted).toEqual(['content/prefabs/hut.prefab.json']);
  });

  it('setMapProps changes only the fields it names', async () => {
    const dir = writeGameFolder(demoGameSpec());
    const { project } = await openProject(dir);
    if (project === null) throw new Error('no project');
    const before = project.maps.get('demo:town');
    if (before === undefined) throw new Error('no town');
    const floors = [...before.meta.floors];
    const result = applyOps(project, [
      { op: 'setMapProps', mapId: 'demo:town', patch: { persistence: { entities: true, tiles: false } } },
    ]);
    if (!result.ok) throw new Error('apply failed');
    const town = project.maps.get('demo:town');
    expect(town?.meta.floors).toEqual(floors);
    expect(town?.meta.persistence).toEqual({ entities: true, tiles: false });
    applyOps(project, [{ op: 'setMapProps', mapId: 'demo:town', patch: { instancePolicy: 'perParty' } }]);
    writeProjectFiles(dir, project, ['content/maps/town/map.json']);
    expect(JSON.parse(readFileSync(join(dir, 'content/maps/town/map.json'), 'utf8'))).toMatchObject({
      floors,
      instancePolicy: 'perParty',
      persistence: { entities: true, tiles: false },
    });
  });

  it('reports a broken config and bad JSON with a line', async () => {
    const dir = writeGameFolder(demoGameSpec());
    writeFileSync(join(dir, 'content/maps/cave/map.json'), '{\n  "width": 10,\n  "height": 10,,\n}\n');
    expect((await openProject(dir)).problems).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'TW1012', file: 'content/maps/cave/map.json', line: 3 }),
      ]),
    );
    writeFileSync(join(dir, 'flagstone.config.ts'), 'export default nope(;');
    expect((await openProject(dir)).problems).toMatchObject([{ code: 'TW1010' }]);
  });
});
