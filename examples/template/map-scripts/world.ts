import type { MapBuilder } from '@flagstone-engine/schema';

/**
 * Builds the maps from nothing: the town (walls, a road, the elder's house)
 * and the forest east of it, joined by portals.
 *
 * The files in content/maps/ are this script's output. To change the maps,
 * edit this script, delete content/maps/ and run:
 *   flagstone map script map-scripts/world.ts
 * For small changes the other `flagstone map` commands edit the files directly.
 */

/** Global tile IDs of the placeholder tileset (`flagstone docs content`). */
const GRASS = 1;
const DIRT = 2;
const FLOOR = 4;
const WALL = 5;
const WATER = 6;
const TREE = 7;
const DOOR = 8;
const PORTAL = 11;

export default (b: MapBuilder): string => {
  const town = b.newMap('town', {
    width: 24,
    height: 18,
    tilesets: ['mygame:placeholder'],
    layers: [{ id: 'ground', pass: 'ground' }],
  });
  town.fill(GRASS).rect(0, 0, 24, 18, WALL, { outline: true });
  town.rect(1, 9, 22, 1, DIRT).rect(11, 6, 1, 3, DIRT);
  // The elder's house, door facing the road; she stands at the door (talk to her: E or click).
  town.room(8, 2, 7, 5, { floor: FLOOR, wall: WALL, doors: [{ x: 11, y: 6, tile: DOOR }] });
  town.rect(3, 12, 3, 2, WATER);
  for (const [x, y] of [
    [2, 3],
    [18, 3],
    [20, 13],
    [15, 14],
  ] as const)
    town.set(x, y, TREE);
  town.place({ id: 'start', type: 'spawn_point', x: 6, y: 9 });
  town.place({ id: 'elder', type: 'npc_spawner', x: 11, y: 5, props: { npc: 'mygame:elder' } });
  town.set(22, 9, PORTAL);
  town.place({ id: 'to_forest', type: 'portal', x: 22, y: 9, props: { to: { map: 'mygame:forest', x: 2, y: 12 } } });

  const forest = b.newMap('forest', {
    width: 28,
    height: 24,
    tilesets: ['mygame:placeholder'],
    layers: [{ id: 'ground', pass: 'ground' }],
  });
  forest.fill(GRASS).rect(0, 0, 28, 24, TREE, { outline: true });
  for (let y = 2; y < 22; y += 3) for (let x = 4 + (y % 2) * 2; x < 26; x += 5) forest.set(x, y, TREE);
  forest.rect(1, 12, 10, 1, DIRT);
  forest.set(1, 12, PORTAL);
  forest.place({ id: 'to_town', type: 'portal', x: 1, y: 12, props: { to: { map: 'mygame:town', x: 21, y: 9 } } });
  forest.place({
    id: 'rats_north',
    type: 'npc_spawner',
    x: 14,
    y: 6,
    props: { npc: 'mygame:rat', count: 3, radius: 3, respawnMs: 20000 },
  });
  forest.place({
    id: 'rats_south',
    type: 'npc_spawner',
    x: 20,
    y: 17,
    props: { npc: 'mygame:rat', count: 3, radius: 3, respawnMs: 20000 },
  });

  return 'Built the town (elder, portal east) and the forest (rats).';
};
