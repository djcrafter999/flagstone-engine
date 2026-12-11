import type { MessageOf, ServerMessage } from '@flagstone-engine/protocol';
import { describe, expect } from 'vitest';
import { asciiGame, scenario } from '../src/index.ts';

// Tile IDs of the ASCII tileset: 1 floor, 2 wall.
const ROOM = ['#######', '#.....#', '#.....#', '#.....#', '#######'];
const WALL = 2;

describe('M8 acceptance: live editing', () => {
  scenario('two editors and a player: A paints a wall, B and the player see it, the player is moved', async (t) => {
    const world = await t.startGame(asciiGame(ROOM));
    const a = await world.editor('ann');
    const b = await world.editor('ben');
    const player = await world.bot('alice');
    expect(await player.moveTo(3, 2)).toEqual({ ok: true });
    await b.waitFor(() => b.others().length === 1, { what: 'presence' });
    expect(b.others()[0]?.name).toBe('ann');

    const paint = [
      { op: 'setTiles', mapId: 'test:map', floor: 0, layer: 'ground', cells: [{ x: 3, y: 2, tile: WALL }] },
    ];
    const result = await a.edit(paint, { label: 'Brush' });
    expect(result).toMatchObject({ ok: true, canUndo: true });

    // Editor B hears the step, in server order.
    await b.waitFor(() => b.edits().length === 1, { what: 'the edit' });
    expect(b.edits()[0]).toMatchObject({ by: 'ann', ops: paint, target: null });
    // The player gets the tile change and stands next to the new wall.
    const tiles = player.received.filter((m): m is MessageOf<ServerMessage, 'tiles'> => m.t === 'tiles');
    expect(tiles.at(-1)?.tiles).toEqual([{ x: 3, y: 2, layer: 'ground', tile: WALL }]);
    await player.waitFor(() => player.self().x !== 3 || player.self().y !== 2, { what: 'being moved' });
    expect(player.self()).toMatchObject({ x: 3, y: 1, floor: 0 });
    expect(world.instance()?.grid.blocksMove(3, 2)).toBe(true);
    // The template changed and the edit log has it.
    expect(world.instance()?.tileAt(3, 2, 0, 'ground')).toBe(WALL);
    expect(world.storage.listEdits()).toMatchObject([{ actor: 'ann', label: 'Brush', target: null }]);

    // Undo puts the floor back, for everyone.
    expect(await a.undo()).toMatchObject({ ok: true, canUndo: false, canRedo: true });
    await b.waitFor(() => b.edits().length === 2, { what: 'the undo' });
    expect(world.instance()?.grid.blocksMove(3, 2)).toBe(false);
  });

  scenario('moderators get the admin panel but cannot edit; players cannot join as editors', async (t) => {
    const world = await t.startGame(asciiGame(ROOM));
    const mod = await world.editor('mo', { role: 'moderator' });
    const refused = await mod.edit([{ op: 'removeEntity', mapId: 'test:map', id: 'x' }]);
    expect(refused).toMatchObject({ ok: false, problems: [{ code: 'TW1073' }] });
    await world.bot('alice');
    const players = (await mod.query('players')) as { name: string }[];
    expect(players.map((p) => p.name)).toEqual(['alice']);
    expect(await mod.query('stats')).toMatchObject({ players: 1, editors: 1, instances: 1 });
    await expect(world.editor('pat', { role: 'player' as 'moderator' })).rejects.toThrow(/forbidden/);
  });

  scenario('a refused edit changes nothing; instance edits need persistence.tiles', async (t) => {
    const world = await t.startGame(asciiGame(ROOM, { maps: { vault: { rows: ROOM, persistence: { tiles: true } } } }));
    const a = await world.editor('ann');
    const bad = await a.edit([
      { op: 'setTiles', mapId: 'test:map', floor: 0, layer: 'ground', cells: [{ x: 1, y: 1, tile: WALL }] },
      { op: 'setTiles', mapId: 'test:map', floor: 0, layer: 'ground', cells: [{ x: 99, y: 1, tile: WALL }] },
    ]);
    expect(bad).toMatchObject({ ok: false, problems: [{ code: 'TW1016' }] });
    expect(world.instance()?.tileAt(1, 1, 0, 'ground')).toBe(1);

    const cell = [
      { op: 'setTiles', mapId: 'test:map', floor: 0, layer: 'ground', cells: [{ x: 1, y: 1, tile: WALL }] },
    ];
    expect(await a.edit(cell, { target: { instance: 'test:map#shared' } })).toMatchObject({
      ok: false,
      problems: [{ code: 'TW1071' }],
    });
    const vault = [{ ...cell[0], mapId: 'test:vault' }];
    expect(await a.edit(vault, { target: { instance: 'test:vault#shared' } })).toMatchObject({ ok: true });
    // Only the instance changed: an override, not the template.
    const instance = world.instance('test:vault');
    expect(instance?.tileOverrides()).toEqual([{ x: 1, y: 1, floor: 0, layer: 'ground', tile: WALL }]);
    expect(world.server.project.maps.get('test:vault')?.chunks.get('0/0_0')?.get('ground')?.[33]).toBe(1);
    expect(await a.edit(vault, { target: { instance: 'test:vault#nope' } })).toMatchObject({
      ok: false,
      problems: [{ code: 'TW1072' }],
    });
    // Undo removes the override; the instance is saved with it gone.
    expect(await a.undo()).toMatchObject({ ok: true });
    expect(instance?.tileOverrides()).toEqual([]);
  });
});
