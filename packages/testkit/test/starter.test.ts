import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fileText, MapBuilder, mapFiles } from '@flagstone-engine/schema';
import { gameValidateOptions, openProject } from '@flagstone-engine/server';
import { describe, expect, it } from 'vitest';
import buildStarter from '../../../examples/starter/map-scripts/starter.ts';
import { scenario } from '../src/index.ts';

const starter = join(dirname(fileURLToPath(import.meta.url)), '../../../examples/starter');

describe('examples/starter', () => {
  it('has exactly the maps its map script builds', async () => {
    const opened = await openProject(starter);
    if (opened.project === null) throw new Error('starter does not load');
    const committed = [...opened.project.maps.values()].flatMap((m) => mapFiles(m)).sort();
    opened.project.maps.clear();
    const builder = new MapBuilder(opened.project, { entityTypes: gameValidateOptions(opened.project).entityTypes });
    buildStarter(builder);
    const built = [...opened.project.maps.values()].flatMap((m) => mapFiles(m)).sort();
    expect(built).toEqual(committed);
    const fix = 'Run map-scripts/starter.ts as its comment says and commit the result.';
    for (const file of built) {
      const text = fileText(opened.project, file);
      const disk = readFileSync(join(starter, file), 'utf8');
      expect(text === null ? null : JSON.parse(text), `${file}. ${fix}`).toEqual(JSON.parse(disk));
    }
  });

  scenario('boots, and two players walk the town and see each other', async (t) => {
    const world = await t.startGame(starter);
    const [a, b] = await world.bots('alice', 'bob');
    if (a === undefined || b === undefined) throw new Error('bots missing');
    expect(a.self()).toMatchObject({ x: 12, y: 9 });
    // Into the house at the bottom left, through its door at (9, 17).
    expect(await a.moveTo(6, 16)).toEqual({ ok: true });
    await b.waitFor(() => b.find('alice')?.x === 6 && b.find('alice')?.y === 16);
    // The outer wall.
    expect(await b.moveTo(0, 0)).toEqual({ ok: false, code: 'blocked' });
  });

  scenario('a player climbs to the upper floor of the house and takes the portal to the cave', async (t) => {
    const world = await t.startGame(starter);
    const [a, b] = await world.bots('alice', 'bob');
    if (a === undefined || b === undefined) throw new Error('bots missing');
    // Through the door at (6, 7) and up the stairs at (7, 4).
    expect(await a.moveTo(5, 5, 1)).toEqual({ ok: true });
    await b.waitFor(() => b.find('alice') === undefined, { what: 'alice going upstairs' });
    expect(await a.moveTo(12, 9, 0)).toEqual({ ok: true });
    await a.intent('core:moveTo', { x: 28, y: 2, floor: 0 });
    await a.waitFor(() => a.mapId() === 'starter:cave', { what: 'arrival in the cave', timeoutTicks: 1000 });
    expect(a.self()).toMatchObject({ x: 3, y: 2, floor: 0 });
    // The helpers see the map the bot is on.
    expect(world.instance('starter:cave')?.map.id).toBe('starter:cave');
    expect(world.ascii(0, 'starter:cave')).toContain('alice at (3, 2)');
    expect(world.describe()).toContain('Map starter:cave:');
    expect(world.command('teleport alice 4 3 0 starter:cave')).toMatchObject({ ok: true });
    await a.waitFor(() => a.self().x === 4 && a.self().y === 3, { what: 'the teleport' });
  });
});
