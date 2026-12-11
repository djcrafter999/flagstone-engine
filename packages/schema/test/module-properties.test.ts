import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { CORE_ENTITY_TYPES, fileRef, findRefs, loadProject, validateProject } from '../src/index.ts';
import { sourceFiles, toSource } from './project-fixture.ts';

const Sound = z.strictObject({ file: fileRef('The sound file.'), volume: z.number().default(1) });
const contentTypes = { sounds: Sound };
const mapProperties = { lighting: z.strictObject({ ambient: z.string().regex(/^#[0-9a-f]{6}$/) }) };
const tileProperties = { light: z.strictObject({ radius: z.number().positive() }) };

function check(edit: (files: Record<string, unknown>) => void, assets: readonly string[] = []) {
  const spec = sourceFiles();
  edit(spec.files);
  const source = { ...toSource(spec), assets: new Set(assets) };
  const loaded = loadProject(source, { contentTypes });
  if (loaded.project === null) throw new Error('no project');
  return [
    ...loaded.problems,
    ...validateProject(loaded.project, {
      contentTypes,
      entityTypes: CORE_ENTITY_TYPES,
      mapProperties,
      tileProperties,
    }),
  ];
}

const mapJson = (files: Record<string, unknown>): Record<string, unknown> =>
  files['content/maps/town/map.json'] as Record<string, unknown>;

describe('module map and tile properties', () => {
  it('checks the keys a module owns and leaves the rest free', () => {
    const problems = check((files) => {
      mapJson(files).properties = { lighting: { ambient: 'dark' }, myScriptValue: 3 };
    });
    expect(problems.map((p) => [p.code, p.file, p.path])).toEqual([
      ['TW1076', 'content/maps/town/map.json', '/properties/lighting/ambient'],
    ]);
    expect(problems[0]?.line).toBeGreaterThan(0);
  });

  it('accepts a valid value', () => {
    const problems = check((files) => {
      mapJson(files).properties = { lighting: { ambient: '#102030' } };
    });
    expect(problems).toEqual([]);
  });

  it('checks tile properties in tilesets', () => {
    const problems = check((files) => {
      const t = files['content/tilesets/terrain.tileset.json'] as { tiles: Record<string, unknown> };
      t.tiles['2'] = { properties: { light: { radius: -1 }, other: 'free' } };
    });
    expect(problems.map((p) => [p.code, p.path])).toEqual([['TW1077', '/tiles/2/properties/light/radius']]);
  });
});

describe('fileRef', () => {
  it('is found as a file reference', () => {
    expect(findRefs(Sound, { file: 'hit.wav', volume: 1 })).toEqual([{ type: 'file', id: 'hit.wav', path: '/file' }]);
  });

  it('must name a file next to the content file', () => {
    const files = (f: Record<string, unknown>) => {
      f['content/sounds/hit.json'] = { file: 'hit.wav' };
      f['content/sounds/miss.json'] = { file: 'mis.wav' };
    };
    const problems = check(files, ['content/sounds/hit.wav', 'content/sounds/miss.wav']);
    expect(problems.map((p) => [p.code, p.file, p.path])).toEqual([['TW1078', 'content/sounds/miss.json', '/file']]);
    expect(problems[0]?.fix).toContain('miss.wav');
  });
});
