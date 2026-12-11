import { describe, expect, it } from 'vitest';
import { defaultValue, fits, kindOf, variantIndex } from '../src/json-schema.ts';
import type { EditorGame, EditorMap } from '../src/model.ts';
import {
  clipToPrefab,
  copyArea,
  floodCells,
  lineCells,
  moveOps,
  paintCells,
  pasteOps,
  prefabToClip,
  rectBetween,
  singleBrush,
} from '../src/tools.ts';

/** A 6x4 map with one ground layer: grass (1) everywhere, a wall (2) column at x = 3. */
function map(): EditorMap {
  const cells = new Array<number>(32 * 32).fill(0);
  for (let y = 0; y < 4; y++) for (let x = 0; x < 6; x++) cells[y * 32 + x] = x === 3 ? 2 : 1;
  return {
    id: 'g:m',
    dir: 'content/maps/m',
    meta: { width: 6, height: 4, floors: [0], tilesets: ['g:a', 'g:b'], layers: [{ id: 'ground', pass: 'ground' }] },
    entities: [{ id: 'door', type: 'portal', x: 1, y: 1, floor: 0, props: {} }],
    chunks: { '0/0_0': { ground: cells } },
  };
}

const tileset = (id: string, count: number) => ({
  id,
  image: '',
  columns: count,
  count,
  margin: 0,
  spacing: 0,
  tiles: {},
  file: '',
  value: { image: '', columns: count, count, tiles: {} },
});

const game: EditorGame = {
  id: 'g',
  name: 'G',
  tileSize: 16,
  playerSprite: 'g:p',
  startMap: 'g:m',
  tilesets: [tileset('g:a', 4), tileset('g:b', 4)],
  sprites: [],
  maps: [map()],
  prefabs: [],
  scripts: [],
  contentTypes: [],
  entityTypes: [],
  content: {},
};

describe('editor tools', () => {
  it('draws lines without gaps and floods only matching tiles', () => {
    expect(lineCells({ x: 0, y: 0 }, { x: 3, y: 1 })).toHaveLength(4);
    const area = floodCells(map(), 0, 'ground', { x: 0, y: 0 });
    expect(area).toHaveLength(12);
    expect(area.every((c) => c.x < 3)).toBe(true);
  });

  it('paints a block brush at a point and tiles it over a rectangle', () => {
    const brush = { width: 2, height: 1, tiles: [[5, 6]] };
    expect(paintCells(map(), brush, [{ x: 5, y: 0 }], { tiled: false })).toEqual([{ x: 5, y: 0, tile: 5 }]);
    const rect = paintCells(
      map(),
      brush,
      [
        { x: 0, y: 0 },
        { x: 1, y: 0 },
        { x: 2, y: 0 },
      ],
      { tiled: true, origin: { x: 0, y: 0 } },
    );
    expect(rect.map((c) => c.tile)).toEqual([5, 6, 5]);
    expect(paintCells(map(), singleBrush(0), [{ x: 0, y: 0 }], { tiled: false })).toEqual([{ x: 0, y: 0, tile: 0 }]);
  });

  it('moves a selection with its entities, and pastes a copy with fresh entity IDs', () => {
    const m = map();
    const r = rectBetween({ x: 1, y: 1 }, { x: 0, y: 0 });
    const ops = moveOps(m, 0, ['ground'], r, 3, 0);
    expect(ops).toContainEqual({ op: 'updateEntity', mapId: 'g:m', id: 'door', patch: { x: 4, y: 1 } });
    // The wall column at x = 3 is covered by grass from the moved area.
    expect(ops[0]).toMatchObject({ op: 'setTiles', layer: 'ground' });
    const clip = copyArea(m, 0, ['ground'], { x: 3, y: 0, w: 2, h: 2 });
    const pasted = pasteOps(m, 0, clip, { x: 0, y: 2 }, false);
    expect(pasted[0]).toMatchObject({
      op: 'setTiles',
      cells: [
        { x: 0, y: 2, tile: 2 },
        { x: 0, y: 3, tile: 2 },
      ],
    });
    const withDoor = pasteOps(m, 0, copyArea(m, 0, ['ground'], { x: 0, y: 0, w: 2, h: 2 }), { x: 4, y: 2 }, false);
    expect(withDoor.at(-1)).toMatchObject({ op: 'addEntity', entity: { id: 'door_2', x: 5, y: 3 } });
  });

  it('turns a selection into a prefab with its own tilesets, and back', () => {
    const m = {
      ...map(),
      chunks: { '0/0_0': { ground: Object.assign(new Array<number>(1024).fill(0), { 0: 5, 1: 6 }) } },
    };
    const prefab = clipToPrefab(game, m, copyArea(m, 0, ['ground'], { x: 0, y: 0, w: 2, h: 1 }));
    expect(prefab).toEqual({ width: 2, height: 1, tilesets: ['g:b'], layers: { ground: [[1, 2]] } });
    const back = prefabToClip(game, m, prefab);
    expect(back.missing).toEqual([]);
    expect(back.clip.layers['ground']).toEqual([[5, 6]]);
  });
});

describe('JSON Schema forms', () => {
  const schema = {
    type: 'object',
    properties: {
      name: { type: 'string' },
      sprite: { type: 'string', 'x-flagstone-ref': 'sprites' },
      count: { type: 'integer', minimum: 1 },
      kind: { anyOf: [{ type: 'object', properties: { t: { const: 'a' } }, required: ['t'] }, { type: 'number' }] },
      tags: { type: 'array', items: { type: 'string' } },
      speed: { type: 'number', default: 2 },
    },
    required: ['name', 'sprite', 'count', 'kind'],
    additionalProperties: false,
  };

  it('fills required fields with defaults and the first existing reference', () => {
    expect(defaultValue(schema, schema, (t) => (t === 'sprites' ? ['g:hero'] : []))).toEqual({
      name: '',
      sprite: 'g:hero',
      count: 1,
      kind: { t: 'a' },
    });
  });

  it('tells union variants apart', () => {
    const kind = schema.properties.kind;
    expect(kindOf(kind)).toBe('union');
    expect(variantIndex(kind, { t: 'a' }, schema)).toBe(0);
    expect(variantIndex(kind, 3, schema)).toBe(1);
    expect(fits(schema, { name: 'x', sprite: 's', count: 1, kind: 2, extra: 1 }, schema)).toBe(false);
  });
});
