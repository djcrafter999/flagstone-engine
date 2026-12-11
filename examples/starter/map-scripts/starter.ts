import type { MapBuilder } from '@flagstone-engine/schema';

/**
 * Builds the starter's maps from nothing: the town (a walled meadow with
 * paths, three houses, a pond and a lake), the cave behind its portal and
 * the warren below the cave (one instance per party: the instances module).
 * The north-west house has an upper storey, reached by stairs, under a roof
 * that hides while you are inside (decision 0013 B).
 *
 * The committed files in content/maps/ are this script's output; a test
 * checks it. To change the maps, edit this script, delete content/maps/
 * and run, from the repository root:
 *   node packages/cli/dist/bin.js map script examples/starter/map-scripts/starter.ts --dir examples/starter
 */

/** Global tile IDs of the placeholder tileset (`pnpm art:placeholder`). */
const GRASS = 1;
const DIRT = 2;
const SAND = 3;
const FLOOR = 4;
const WALL = 5;
const WATER = 6;
const TREE = 7;
const DOOR = 8;
const STAIRS_UP = 9;
const STAIRS_DOWN = 10;
const PORTAL = 11;
const ROOF = 12;

const TREES = [
  [3, 1],
  [23, 1],
  [17, 3],
  [14, 6],
  [3, 10],
  [23, 11],
  [5, 12],
  [3, 20],
  [25, 20],
  [8, 22],
  [9, 26],
  [21, 26],
  [5, 28],
  [26, 28],
] as const;

export default (b: MapBuilder): string => {
  const town = b.newMap('town', {
    width: 32,
    height: 32,
    floors: [0, 1, 2],
    tilesets: ['starter:placeholder'],
    layers: [{ id: 'ground', pass: 'ground' }],
  });
  // Items dropped in town stay on the ground over a server restart (M8, map persistence).
  // Ground items and what players build stay across restarts.
  town.props({ persistence: { entities: true, tiles: true } });
  town.fill(GRASS).rect(0, 0, 32, 32, WALL, { outline: true });

  // Paths: from the north gate down past the house, the main road east, the road south.
  town.rect(11, 1, 2, 1, DIRT).rect(10, 2, 4, 1, DIRT).rect(10, 3, 2, 5, DIRT).rect(6, 8, 6, 1, DIRT);
  town.rect(6, 9, 23, 1, DIRT).rect(14, 10, 2, 20, DIRT).rect(10, 17, 10, 1, DIRT);

  // The two-storey house in the north-west: door at (6, 7), stairs at (7, 4).
  town.room(3, 3, 6, 5, { floor: FLOOR, wall: WALL, doors: [{ x: 6, y: 7, tile: DOOR }] });
  town.room(3, 3, 6, 5, { floor: FLOOR, wall: WALL }, { floor: 1 });
  town.rect(3, 3, 6, 5, ROOF, { floor: 2 });
  town.set(7, 4, STAIRS_UP).set(7, 4, STAIRS_DOWN, { floor: 1 });
  town.place({ id: 'house_up', type: 'stairs', x: 7, y: 4, props: { to: { floor: 1 } } });
  town.place({ id: 'house_down', type: 'stairs', x: 7, y: 4, floor: 1, props: { to: { floor: 0 } } });

  // Two houses on the road south, facing each other.
  town.room(4, 14, 6, 5, { floor: FLOOR, wall: WALL, doors: [{ x: 9, y: 17, tile: DOOR }] });
  town.room(20, 13, 7, 6, { floor: FLOOR, wall: WALL, doors: [{ x: 20, y: 17, tile: DOOR }] });

  // A lake with a sandy shore in the north-east, a pond in the south-west, a ruined wall.
  town.rect(24, 3, 4, 1, WATER).rect(23, 4, 6, 2, WATER).rect(24, 6, 4, 1, WATER);
  town.set(23, 6, SAND).set(28, 6, SAND).rect(24, 7, 4, 1, SAND);
  town.rect(3, 24, 3, 1, WATER).rect(2, 25, 5, 1, WATER).rect(3, 26, 3, 1, WATER);
  town.rect(22, 22, 1, 2, WALL).rect(22, 24, 5, 1, WALL);
  for (const [x, y] of TREES) town.set(x, y, TREE);
  // A sandy duelling arena north of the road, west of the lake.
  town.rect(18, 2, 5, 5, SAND);

  // The portal to the cave in the north-east corner.
  town.set(28, 2, PORTAL);
  town.place({ id: 'to_cave', type: 'portal', x: 28, y: 2, props: { to: { map: 'starter:cave', x: 3, y: 2 } } });

  // The mayor near the start gives the rat quest (npc, dialogue and quests modules).
  town.place({
    id: 'mayor',
    type: 'npc_spawner',
    x: 14,
    y: 8,
    props: { npc: 'starter:mayor', respawnMs: 5000 },
  });

  // PvP (pvp module): the town square is safe, the arena is open PvP; elsewhere only duels.
  town.place({ id: 'square', type: 'pvp_zone', x: 6, y: 7, props: { mode: 'off', width: 12, height: 5 } });
  town.place({ id: 'arena', type: 'pvp_zone', x: 18, y: 2, props: { mode: 'on', width: 5, height: 5 } });

  // The house on the road south-east is the guild hall, with its guildmaster (guilds module).
  town.place({
    id: 'guildmaster',
    type: 'npc_spawner',
    x: 23,
    y: 15,
    props: { npc: 'starter:guildmaster', radius: 0, respawnMs: 5000 },
  });

  // Trader Bram next to the start sells and buys through his shop (shops module).
  town.place({
    id: 'trader',
    type: 'npc_spawner',
    x: 10,
    y: 8,
    props: { npc: 'starter:trader', respawnMs: 5000 },
  });

  // Rats in the meadows south-west and south-east (npc module; ignored without it).
  town.place({
    id: 'rats_west',
    type: 'npc_spawner',
    x: 6,
    y: 21,
    props: { npc: 'starter:rat', count: 2, radius: 2, respawnMs: 20000 },
  });
  town.place({
    id: 'rats_east',
    type: 'npc_spawner',
    x: 24,
    y: 27,
    props: { npc: 'starter:rat', count: 3, radius: 3, respawnMs: 20000 },
  });

  // A building plot in the south-east corner (the building module): claim it, then build on it.
  town.place({
    id: 'plot_se',
    type: 'building_plot',
    x: 27,
    y: 28,
    props: { width: 4, height: 3, name: 'South-east plot' },
  });

  // Effects (M9): the weather changes every five minutes, music, street lamps,
  // lit windows, the campfire south of the square and smoke from the chimney.
  town.props({
    properties: {
      weather: {
        kinds: [
          { id: 'clear', weight: 3 },
          { id: 'starter:rain', weight: 1 },
          { id: 'starter:fog', weight: 1 },
        ],
        changeEveryMs: 300000,
      },
      music: 'starter:music-town',
    },
  });
  const lamp = { radius: 4, color: '#ffd9a0' };
  const lit = { radius: 2, color: '#ffc870', intensity: 0.8 };
  for (const [id, x, y] of [
    ['lamp_square_w', 9, 9],
    ['lamp_square_e', 17, 9],
    ['lamp_road', 13, 13],
    ['lamp_east', 27, 9],
    ['lamp_hall', 19, 19],
    ['lamp_south', 12, 24],
  ] as const)
    town.place({ id, type: 'light', x, y, props: lamp });
  for (const [id, x, y] of [
    ['window_house', 5, 7],
    ['window_hall', 23, 18],
    ['window_shed', 6, 18],
  ] as const)
    town.place({ id, type: 'light', x, y, props: lit });
  town.place({ id: 'campfire', type: 'emitter', x: 15, y: 21, props: { particles: 'starter:fire' } });
  town.place({ id: 'campfire_smoke', type: 'emitter', x: 15, y: 21, props: { particles: 'starter:smoke' } });
  town.place({
    id: 'campfire_light',
    type: 'light',
    x: 15,
    y: 21,
    props: { radius: 5, color: '#ff9a40', flicker: 0.4 },
  });
  town.place({ id: 'chimney', type: 'emitter', x: 4, y: 3, props: { particles: 'starter:smoke' } });

  const cave = b.newMap('cave', {
    width: 16,
    height: 12,
    tilesets: ['starter:placeholder'],
    layers: [{ id: 'ground', pass: 'ground' }],
  });
  cave.fill(WALL).rect(1, 1, 14, 10, SAND).rect(6, 4, 4, 3, WATER).set(11, 8, TREE).set(4, 8, TREE);
  cave.set(2, 2, PORTAL);
  cave.place({ id: 'to_town', type: 'portal', x: 2, y: 2, props: { to: { map: 'starter:town', x: 27, y: 2 } } });
  cave.set(13, 9, PORTAL);
  cave.place({ id: 'to_warren', type: 'portal', x: 13, y: 9, props: { to: { map: 'starter:warren', x: 3, y: 2 } } });
  // The cave lurker, guarding the far side of the pool.
  cave.place({
    id: 'lurker',
    type: 'npc_spawner',
    x: 12,
    y: 4,
    props: { npc: 'starter:lurker', radius: 1, respawnMs: 60000 },
  });
  // Dark, lit by torches.
  const torch = { radius: 3.5, color: '#ffa050', flicker: 0.3 };
  cave.props({ properties: { lighting: { ambient: '#181420' }, music: 'starter:music-cave' } });
  for (const [id, x, y] of [
    ['torch_entry', 1, 1],
    ['torch_ne', 14, 1],
    ['torch_pillar', 10, 5],
    ['torch_sw', 1, 10],
    ['torch_exit', 14, 9],
  ] as const)
    cave.place({ id, type: 'light', x, y, props: torch });

  // The warren: each party gets its own copy (instancePolicy perParty), with its own rats.
  const warren = b.newMap('warren', {
    width: 12,
    height: 8,
    tilesets: ['starter:placeholder'],
    layers: [{ id: 'ground', pass: 'ground' }],
  });
  warren.props({ instancePolicy: 'perParty' });
  warren.fill(WALL).rect(1, 1, 10, 6, DIRT).set(6, 3, TREE);
  warren.set(2, 2, PORTAL);
  warren.place({ id: 'to_cave', type: 'portal', x: 2, y: 2, props: { to: { map: 'starter:cave', x: 12, y: 9 } } });
  warren.place({
    id: 'warren_rats',
    type: 'npc_spawner',
    x: 8,
    y: 4,
    props: { npc: 'starter:rat', count: 2, radius: 2, respawnMs: 30000 },
  });
  warren.props({ properties: { lighting: { ambient: '#302820' }, music: 'starter:music-cave' } });
  warren.place({ id: 'torch_entry', type: 'light', x: 1, y: 1, props: torch });
  warren.place({ id: 'torch_far', type: 'light', x: 10, y: 6, props: torch });

  return 'Built the town (with the two-storey house, rats), the cave (with its lurker) and the warren (per party).';
};
