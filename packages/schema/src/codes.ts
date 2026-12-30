/**
 * The catalogue of every author-facing problem code. Each code has a short
 * title, the area it comes from, an explanation of what went wrong and a
 * general fix. The message that comes with a problem names the exact place
 * and values; the catalogue says what the code means. `flagstone docs
 * errors` prints it, and a test fails when source uses a code missing here.
 */

/** Where a code comes from. */
export type ProblemArea =
  | 'config'
  | 'content'
  | 'map'
  | 'edit'
  | 'map-check'
  | 'tiled'
  | 'storage'
  | 'module'
  | 'script'
  | 'cli'
  | 'art'
  | 'boundaries';

/** One catalogue entry. */
export interface CodeInfo {
  readonly title: string;
  readonly area: ProblemArea;
  readonly explanation: string;
  readonly fix: string;
}

/** Areas in the order the catalogue lists them, with a one-line summary. */
export const PROBLEM_AREAS: Readonly<Record<ProblemArea, string>> = {
  config: 'flagstone.config.ts: loading and checking the game config.',
  content: 'Content files under content/: tilesets, sprites, prefabs and module content.',
  map: 'Map files: map.json, chunks and entities.json.',
  edit: 'Edit operations, `flagstone map` edits and MapBuilder scripts.',
  'map-check': 'Map checks (warnings): reachability and blocked tiles.',
  tiled: 'Importing Tiled maps with `flagstone import-tiled`.',
  storage: 'The SQLite database.',
  module: 'Enabling and configuring modules.',
  script: 'Script files under scripts/.',
  cli: 'The flagstone command line.',
  art: 'Art tools.',
  boundaries: 'The engine repository lint (package boundaries and determinism).',
};

const c = (area: ProblemArea, title: string, explanation: string, fix: string): CodeInfo => ({
  title,
  area,
  explanation,
  fix,
});

/** Every code, keyed by code. */
export const PROBLEM_CODES: Readonly<Record<string, CodeInfo>> = {
  // Content and maps.
  TW1001: c(
    'content',
    'Does not match the format',
    'A value in the config, a content file, a map file or a setMapProps edit does not match its format (a missing field, a wrong type, an unknown key).',
    'Fix the value at the reported path; `flagstone docs` and `flagstone schema` show each format.',
  ),
  TW1003: c(
    'map',
    'Unknown tileset',
    "A map's `tilesets` list names a tileset that no content file defines.",
    'Use the ID of a tileset file in content/tilesets (`flagstone content list tileset`), or add the tileset.',
  ),
  TW1004: c(
    'map',
    'Tile ID out of range',
    "A chunk holds a tile ID beyond the map's tilesets. Tile IDs count through the map's tilesets in order, from 1; 0 is empty.",
    "Paint with tile IDs from the map's tilesets, or append the missing tileset to map.json.",
  ),
  TW1005: c(
    'config',
    'Unknown start map',
    '`startMap` in flagstone.config.ts names a map that does not exist.',
    'Use the ID of a map folder under content/maps, or create the map with `flagstone map new`.',
  ),
  TW1006: c(
    'config',
    'Start position outside the map',
    '`startPosition` lies outside the start map, or on a floor the map does not have.',
    'Pick x, y and floor inside the map (`flagstone map info <map>` shows its size and floors).',
  ),
  TW1007: c(
    'config',
    'Unknown player sprite',
    '`player.sprite` names a sprite that no content file defines.',
    'Use the ID of a sprite file in content/sprites, or add the sprite.',
  ),
  TW1009: c(
    'config',
    'No game config',
    'The folder has no flagstone.config.ts, so it is not a game folder.',
    'Run the command inside a game folder, pass its path, or create a game with `flagstone new`.',
  ),
  TW1010: c(
    'config',
    'Config failed to load',
    'Importing flagstone.config.ts threw an error (a syntax error, a bad import, or code that throws).',
    'Fix the error the message names, in the config or the files it imports.',
  ),
  TW1011: c(
    'config',
    'Config has no default export',
    'flagstone.config.ts loaded but exports nothing as default.',
    'End the file with `export default defineGame({...})`.',
  ),
  TW1012: c(
    'content',
    'Not valid JSON',
    'A content file could not be parsed as JSON.',
    'Fix the syntax at the reported line (a missing comma or quote, or a trailing comma).',
  ),
  TW1013: c(
    'content',
    'ID outside the game namespace',
    "An ID does not have the form <game id>:<name>, or uses another game's namespace.",
    'Use <game id>:<name> with <name> in lowercase letters, digits, _ or -.',
  ),
  TW1014: c(
    'content',
    'Image missing or unreadable',
    'A tileset or sprite image path does not point at a readable PNG inside the game folder.',
    'Put the PNG next to the JSON file and fix the `image` path.',
  ),
  TW1015: c(
    'content',
    'Image too small for the tile grid',
    "The image is smaller than `columns` x rows of tiles at the game's tile size need.",
    "Check `columns`, `count` and the game's tileSize; `flagstone art inspect <png>` guesses the grid.",
  ),
  TW1016: c(
    'map',
    'Chunk outside the map',
    'A chunk is on a floor the map does not list, lies outside the map size, or paints tiles beyond its edge.',
    'Make the map larger or add the floor in map.json, or remove the tiles.',
  ),
  TW1017: c(
    'map',
    'Unknown entity type',
    'A placed entity has a type that neither the core nor an enabled module defines. A near-miss of a known type is an error; otherwise it is a warning and the entity is ignored.',
    'Fix the type, or enable the module that defines it (`flagstone docs entity-types`).',
  ),
  TW1018: c(
    'map',
    'Invalid entity props',
    "A placed entity's props do not match its type's schema.",
    "Fix the prop at the reported path; `flagstone docs entity-types` lists each type's props.",
  ),
  TW1019: c(
    'map',
    'Entity outside the map',
    'A placed entity stands outside the map, or on a floor the map does not have.',
    'Move it inside the map (`flagstone map info <map>` shows size and floors).',
  ),
  TW1020: c(
    'map',
    'Bad portal target',
    "A portal's `to.map` names a map that does not exist, or its target tile is outside that map.",
    'Use an existing map (`flagstone map new` creates one) and a tile inside it.',
  ),
  TW1021: c(
    'map',
    'Stairs to a bad floor',
    'Stairs lead to the floor they stand on, or to a floor the map does not have.',
    "Point `to.floor` at another of the map's floors.",
  ),
  TW1022: c(
    'map',
    'Duplicate entity ID',
    'Two placed entities on one map share an ID.',
    'Give each placed entity its own ID.',
  ),
  TW1023: c(
    'content',
    'Character sprite missing an animation',
    "The player's sprite lacks an `idle` or `walk` animation (or its directional forms such as `walk_north`).",
    'Add the animation to the sprite file.',
  ),
  TW1024: c(
    'content',
    'Unrecognised content file',
    'A file under content/ matches no content file pattern, so it is ignored.',
    'Name it <name>.tileset.json, <name>.sprite.json, <name>.prefab.json, a module content file (content/<type>/<name>.json), or a map file; or move it out of content/.',
  ),
  TW1025: c(
    'map',
    'Undeclared layer',
    'A chunk paints a layer that map.json does not declare.',
    'Add the layer to map.json `layers`, or fix the layer name in the chunk.',
  ),
  TW1026: c(
    'content',
    'Animation frame outside the tileset',
    'A tile animation names a frame index beyond the tileset.',
    "Use frame indices from 0 to the tileset's count minus one.",
  ),
  TW1075: c(
    'map',
    'Unknown instance policy',
    "A map's `instancePolicy` names a policy that neither the core (`shared`) nor an enabled module provides. A near miss of a known name is an error; any other name is a warning (its module may be left out), and the map runs one shared instance.",
    'Fix the spelling, or enable the module that provides the policy (the `instances` module has `perParty` and `perPlayer`).',
  ),
  TW1076: c(
    'map',
    'Map property does not fit its module',
    "A map's `properties` sets a key that an enabled module owns (`lighting`, `weather`, `music`), with a value its schema refuses.",
    'Fix the value; `flagstone docs module <id>` shows the shape.',
  ),
  TW1077: c(
    'content',
    'Tile property does not fit its module',
    "A tileset tile's `properties` sets a key that an enabled module owns (`light`, `particles`), with a value its schema refuses.",
    'Fix the value; `flagstone docs module <id>` shows the shape.',
  ),
  TW1078: c(
    'content',
    'Asset file missing',
    'A content object names a file (a sound) that is not in the project, relative to the content file.',
    'Put the file next to the JSON file (`.wav`, `.ogg` or `.mp3`), or fix the path.',
  ),
  TW1079: c(
    'config',
    'Screens show more than players see',
    '`minTiles` asks for more tiles across or down than `viewRadius` covers (2 x `viewRadius` + 1). Nothing further away is sent, so characters appear and vanish inside the screen and the edges can stay dark.',
    'Raise `viewRadius` to at least half of `minTiles`, or lower `minTiles`.',
  ),
  TW1080: c(
    'content',
    'Content value without effect',
    "A content object sets something the enabled modules do not use, such as an NPC's `bonus` for a name that is not a resource of the stats module. The game runs and ignores it.",
    'Use a name the message lists, or remove the value.',
  ),
  TW1027: c(
    'config',
    'Start tile blocks movement',
    'The start position is on a tile that blocks movement, so new players are stuck.',
    'Move `startPosition` onto a walkable tile.',
  ),
  TW1030: c(
    'map',
    'Map folder without map.json',
    'A folder under content/maps has chunks or entities but no map.json, so the map does not exist.',
    'Create the map with `flagstone map new`, or remove the folder.',
  ),
  TW1031: c(
    'content',
    'Tile entry outside the tileset',
    'The `tiles` object of a tileset has a key beyond its tile count.',
    "Use tile indices from 0 to the tileset's count minus one.",
  ),
  TW1032: c(
    'config',
    'Inline content in the config',
    'The config holds maps, tilesets or sprites inline, which is no longer read.',
    'Move them into content files; `flagstone map new` creates maps.',
  ),

  // Edit operations and MapBuilder.
  TW1040: c(
    'edit',
    'Invalid edit operation',
    'An edit operation does not match its format.',
    'Fix the field at the reported path; docs/06-editor.md lists the operations.',
  ),
  TW1041: c(
    'edit',
    'Unknown map',
    'An edit or a map tool names a map that does not exist.',
    'Use an existing map ID (`flagstone map info`), or create it with `flagstone map new`.',
  ),
  TW1042: c(
    'edit',
    'Unknown entity',
    'An update or remove names an entity ID that is not on the map.',
    "Use an ID from the map's entities (`flagstone map info <map>`).",
  ),
  TW1043: c(
    'edit',
    'Content still in use',
    'A tileset cannot be removed while maps use it, nor the player sprite while the config names it.',
    'Remove the uses first.',
  ),
  TW1044: c(
    'edit',
    'Change would drop tiles',
    'Shrinking a map or removing a floor would throw away painted tiles.',
    'Clear those tiles first, or keep the size and floors.',
  ),
  TW1045: c(
    'edit',
    'Tileset order is fixed',
    "Reordering or removing a map's tilesets would change every tile ID on it.",
    'Only append tilesets to a map that has tiles.',
  ),
  TW1046: c(
    'edit',
    'Map already exists',
    'A new map would replace an existing one.',
    'Pick another name, change the map with setMapProps, or remove it first.',
  ),
  TW1047: c(
    'edit',
    'Not a tile on this map',
    "A tile reference is neither a global tile ID nor <tileset>/<index> with one of the map's tilesets.",
    "Use a global tile ID, or <tileset>/<index> naming one of the map's tilesets.",
  ),
  TW1048: c(
    'edit',
    'Unknown prefab',
    'A stamp names a prefab that no content file defines.',
    'Use the ID of a prefab file (`flagstone content list prefab`).',
  ),

  TW1049: c(
    'edit',
    'Unknown content type',
    'An edit operation names a content type that neither the core nor an enabled module defines.',
    'Use tilesets, sprites, maps, prefabs or a type from `flagstone docs content`.',
  ),
  TW1038: c(
    'edit',
    'Content file cannot be rewritten',
    'An edit would rewrite an array content file in which some objects failed to load, and would drop them; or `into` names a file that holds no objects of the type.',
    'Fix the problems `flagstone validate` reports in that file first, or leave out `into`.',
  ),

  // Live editing (06-editor.md, live mode).
  TW1070: c(
    'edit',
    'Content is in use',
    'A live edit would remove a content object that something in the running world uses (an item in a bag or on the ground, a living NPC).',
    'Remove those uses first (the message lists them), or remove the object while the server is stopped.',
  ),
  TW1071: c(
    'edit',
    'Instance edits need persistent tiles',
    "An edit targets one running instance, but the map does not save its tile overrides, so the change would be lost and could not be kept apart from the template's.",
    'Set `persistence.tiles: true` in the map settings, or edit the template instead.',
  ),
  TW1072: c(
    'edit',
    'Not an instance edit',
    "An edit for one instance holds operations other than `setTiles` on that instance's map, or names an instance that is not running.",
    'Edit placed entities, content and map settings on the template; pick a running instance from the target list.',
  ),
  TW1073: c(
    'edit',
    'Editing needs the admin role',
    'Only admin accounts may change the game in a live editor; moderators may use the admin panel.',
    'Ask an admin to run `setrole <account> admin`, or log in with an admin account.',
  ),
  TW1074: c(
    'edit',
    'Applies after a restart',
    "The change was saved, but a running world cannot change a map's size, floors, layers or tilesets, or add and remove maps, while players are in it. `flagstone dev` rebuilds its world; other servers pick it up at the next start.",
    'Restart the server when it suits the players.',
  ),

  // Map checks.
  TW1050: c(
    'map-check',
    'Map has no way in',
    'No spawn point, start position or portal leads to the map, so players can never reach it.',
    'Place a spawn_point (`flagstone map place`) or point a portal at the map.',
  ),
  TW1051: c(
    'map-check',
    'Entity on a blocked tile',
    'An entity stands on a tile that blocks movement, so nobody can step on it.',
    'Move the entity to a walkable tile, or clear the tile under it.',
  ),
  TW1052: c(
    'map-check',
    'Stairs land on a blocked tile',
    'Stairs lead to a blocked tile on the other floor.',
    'Point the stairs at a walkable tile.',
  ),
  TW1053: c(
    'map-check',
    'Unreachable area',
    'Walkable tiles exist that no entry point can reach.',
    'Open a path (door, stairs, portal) to the area, or fill it with blocking tiles.',
  ),

  // Tiled import.
  TW1060: c(
    'tiled',
    'Not a Tiled JSON map',
    'The file does not exist or is not JSON.',
    'Save the map from Tiled as JSON (File > Save As... > .tmj).',
  ),
  TW1061: c(
    'tiled',
    'Unsupported Tiled map',
    'The map is not orthogonal, is infinite, or has another setting the engine cannot use.',
    'Follow the message: make an orthogonal, fixed-size map in Tiled.',
  ),
  TW1062: c(
    'tiled',
    'Unusable Tiled tileset',
    'A tileset entry has no firstgid, its file is missing or in XML (.tsx), it is an image collection, or its tile size differs from the game.',
    "Follow the message: export JSON tilesets (.tsj) with one image and the game's tile size.",
  ),
  TW1063: c(
    'tiled',
    'Unsupported layer settings',
    'A layer uses settings (offset, parallax, tint, opacity) the engine ignores.',
    'Remove the settings in Tiled, or ignore this warning if the import looks right.',
  ),
  TW1064: c(
    'tiled',
    'Flipped or bad tiles',
    'Tiles are flipped or rotated (imported unflipped), or use IDs outside every tileset.',
    'Add flipped versions of the tiles to the tileset image and paint with them.',
  ),
  TW1065: c(
    'tiled',
    'Tile data dropped',
    'A tile or tileset has properties, classes, collision shapes or other data the engine does not read; it is dropped.',
    'Tile properties are blocksMove, blocksSight, moveCost, tall and tags (comma-separated).',
  ),
  TW1066: c(
    'tiled',
    'Unsupported object',
    'An object uses a template, has no class, lies outside the map, or has a shape of which only the position is used.',
    'Follow the message: detach templates, set the Class to an entity type, and use point objects for entities.',
  ),
  TW1067: c(
    'tiled',
    'Layer renamed',
    'A layer name is not a valid layer ID, so it was converted.',
    'Name layers f<floor>/<below|above>/<id> in Tiled to control the result.',
  ),
  TW1068: c(
    'tiled',
    'Layer without tile data',
    'A tile layer has no data, usually because the map is infinite.',
    'Turn off "Infinite" in Tiled (Map > Map Properties) and save again.',
  ),
  TW1069: c(
    'tiled',
    'Import would overwrite',
    'The game already has a map or tileset with the name the import would create.',
    'Pick another name with --as, or pass --force to replace them.',
  ),

  // Storage.
  TW1100: c(
    'storage',
    'Cannot open database',
    'The database file does not exist, or cannot be opened.',
    'Check the path and its permissions, or pass --db.',
  ),
  TW1101: c(
    'storage',
    'Database is newer than the engine',
    'The database schema version is newer than this engine knows.',
    'Upgrade Flagstone, or restore a backup made with this version.',
  ),
  TW1102: c(
    'storage',
    'Corrupt database value',
    'A stored value has the wrong type or shape.',
    'Restore the database from a backup (`flagstone db backup` makes one).',
  ),
  TW1103: c(
    'storage',
    'Pending migrations',
    'The database needs migrations before it can be used read-only.',
    'Run `flagstone db migrate`, or start the server, which migrates on open.',
  ),
  TW1104: c(
    'storage',
    'Migration failed',
    'A schema migration threw an error; the database was left unchanged.',
    'Restore the database from a backup and report the problem.',
  ),

  // Modules.
  TW1200: c(
    'module',
    'Not a module',
    'An entry in `modules` in flagstone.config.ts is not a module.',
    'Import the module package and list it as [module, config].',
  ),
  TW1201: c(
    'module',
    'Bad or duplicate module ID',
    'A module ID is not valid, or the same module is listed twice.',
    'Use lowercase letters, digits, _ and - in module IDs, and list each module once.',
  ),
  TW1202: c(
    'module',
    'Missing module dependency',
    'A module needs another module that is not enabled.',
    'Add the needed module to `modules` in flagstone.config.ts, or remove the one that needs it.',
  ),
  TW1203: c(
    'module',
    'Module dependency cycle',
    'Modules depend on each other in a cycle.',
    'Make one dependency optional (optionalDependsOn) or talk through events.',
  ),
  TW1204: c(
    'module',
    'Invalid module config',
    "A module's config in flagstone.config.ts does not match its schema.",
    'Fix the value at the reported path; `flagstone docs module <id>` shows the config.',
  ),
  TW1205: c(
    'module',
    'Name outside the module namespace',
    'A module declares a component, intent, event, content type or entity type not prefixed with its own ID.',
    'Name it <module id>:<name>.',
  ),
  TW1206: c(
    'module',
    'Name clash between modules',
    'Two modules (or a module and the core) declare the same name.',
    'Rename it in one of the modules.',
  ),

  // Content types and scripts.
  TW1210: c(
    'content',
    'Missing or mismatched content ID',
    'An object in an array content file has no `id`, or a one-object file has an `id` that differs from its file name.',
    'Add "id": "<game id>:<name>" to each object of an array file; in a one-object file remove `id` or rename the file.',
  ),
  TW1211: c(
    'content',
    'Unknown content type',
    'A content folder matches no content type of an enabled module, so its files are ignored.',
    'Enable the module that defines the type, or move the file (`flagstone docs content-types`).',
  ),
  TW1212: c(
    'content',
    'Unknown reference',
    'A content entry refers to an item, sprite, loot table or other content that does not exist.',
    'Use an existing ID (`flagstone content list <type>`), or add the missing entry.',
  ),
  TW1213: c(
    'script',
    'Unknown script',
    'Content names a script ID that no file in scripts/ defines.',
    'Define it with `export const x = defineScript("<game id>:<name>", ...)` in scripts/, or fix the ID.',
  ),
  TW1214: c(
    'content',
    'Duplicate content ID',
    'Two entries of one content type share an ID.',
    'Give one of them another ID.',
  ),
  TW1215: c(
    'script',
    'Script file failed to load',
    'Importing a file in scripts/ threw an error.',
    'Fix the error the message names, in the file or the files it imports.',
  ),
  TW1216: c(
    'script',
    'Duplicate script ID',
    'Two script files define the same script ID.',
    'Give one of them another ID.',
  ),
  TW1217: c(
    'script',
    'File exports no scripts',
    'A file in scripts/ loads but exports no defineScript result.',
    "Export one: `export const name = defineScript('<game id>:<name>', (ctx, args) => {...})`.",
  ),

  // CLI.
  TWC001: c('cli', 'Unknown command', 'The command is not one flagstone knows.', 'Run `flagstone --help`.'),
  TWC002: c(
    'cli',
    'Browser client not built',
    'The dev server needs the built browser client.',
    'Run `pnpm build` in the Flagstone repository.',
  ),
  TWC003: c(
    'cli',
    'Port in use',
    'The dev server could not listen on the port.',
    'Pass another port with --port, or stop the other server.',
  ),
  TWC004: c(
    'cli',
    'Server failed to start',
    'The dev server threw an error while starting.',
    'Fix what the message says, then run again.',
  ),
  TWC005: c(
    'cli',
    'Usage error',
    'The arguments do not match the command: an unknown option, a missing argument or a bad value.',
    'Run `flagstone <command> --help` for the usage.',
  ),
  TWC006: c(
    'cli',
    'Render failed',
    'A map could not be rendered to PNG.',
    'Check that every tileset image of the map is a readable PNG (`flagstone validate`).',
  ),
  TWC041: c(
    'cli',
    'Effects could not be drawn',
    '`map render --effects` runs the game and its client modules to draw effects, and that failed: an admin command for --time or --weather failed (module not enabled, unknown weather), or a client part threw.',
    'Check the game runs (`flagstone validate`), enable the lighting and weather modules for --time and --weather, and use a weather ID that exists.',
  ),
  TWC042: c(
    'cli',
    "The game's client is not built",
    '`flagstone start` serves the browser client that `flagstone build` writes (default <game>/dist/client), and found no index.html there.',
    'Run `flagstone build <game>` first (again after changing the config, modules or Flagstone version), or pass the built client with --client.',
  ),
  TWC043: c(
    'cli',
    'Capture script not loaded',
    '`flagstone capture` could not import the script, or it does not export exactly one function marked with `capture()`.',
    'Check the path, and export the script as `export const walk = capture(async (c) => { ... })`.',
  ),
  TWC044: c(
    'cli',
    'Capture failed',
    'The capture script threw, a check in it (`c.expect`, `c.waitFor`, `walkTo`) did not hold, or it ran past --timeout-ms.',
    'Follow the message; record the run with --webm, or take a c.shot() before the check, to see what the game did.',
  ),
  TWC045: c(
    'cli',
    'Capture page did not open',
    'Chromium started, but the page for `flagstone capture` did not open; with --webm, usually because Playwright has no ffmpeg for video.',
    'Run `npx playwright install ffmpeg` in the engine checkout, or leave out --webm.',
  ),
  TWC007: c(
    'cli',
    'Game client build failed',
    "Building the browser client with the game's modules failed.",
    "Check that every module in flagstone.config.ts has a client entry (the 'browser' export condition) that builds.",
  ),
  TWC010: c(
    'cli',
    'No running dev server',
    'The command talks to the dev server of the game, but none is running (no data/admin.json, or it is stale).',
    'Start it with `flagstone dev <dir>`, or pass the game folder with --dir.',
  ),
  TWC011: c(
    'cli',
    'Server refused the request',
    'The dev server did not accept the admin token or request.',
    'Restart `flagstone dev`; it writes a new data/admin.json.',
  ),
  TWC012: c(
    'cli',
    'Admin command failed',
    'The server ran the admin command and it failed.',
    'Run `flagstone admin help` for the commands and their arguments.',
  ),
  TWC013: c(
    'cli',
    'Inspect query failed',
    'The server could not answer the inspect query (unknown entity, bad coordinates).',
    'Follow the fix in the message; `flagstone inspect --help` lists the queries.',
  ),
  TWC020: c(
    'cli',
    'Could not start the game for a screenshot',
    'No dev server was running and starting one failed.',
    'Fix what the message says, or start `flagstone dev` yourself and run again.',
  ),
  TWC021: c(
    'cli',
    'Playwright missing',
    'The screenshot command needs Playwright.',
    'Run `pnpm install` in the Flagstone repository.',
  ),
  TWC022: c(
    'cli',
    'Chromium did not start',
    'Headless Chromium could not be launched.',
    'Pass --browser <path to a Chromium or Chrome executable>, or install it once in the engine checkout: `pnpm --filter @flagstone-engine/e2e install-browsers`.',
  ),
  TWC023: c(
    'cli',
    'Client did not reach the game',
    'The browser client did not log in and show the game within the time limit.',
    'Open the URL in a browser to see why; the dev login needs `flagstone dev`.',
  ),

  TWC024: c(
    'cli',
    'Screenshot step failed',
    'A step before the shot failed: moving the character (--at), an admin command (--time, --weather, --command) or saying a line (--say).',
    "Follow the message: a walkable tile, the game's own dev server, or the chat module.",
  ),
  TWC025: c(
    'cli',
    'Nothing to clip',
    'The element --clip names is missing or hidden: the game canvas, or a panel that is not open.',
    'Open the panel with --press (its key), or take a full screenshot to check its ID.',
  ),
  TWC030: c(
    'cli',
    'Game config unreadable',
    'An authoring command (schema, docs, content) could not read the game config.',
    'Fix the config (`flagstone validate` shows the problem), or pass another folder with --dir.',
  ),
  TWC031: c(
    'cli',
    'Unknown schema',
    'No JSON Schema has that name for this game.',
    'Run `flagstone schema` for the list.',
  ),

  TWC032: c(
    'cli',
    'Unknown docs topic',
    'The docs topic, module or error code does not exist.',
    'Run `flagstone docs` for the topics.',
  ),

  TWC033: c(
    'cli',
    'Unknown content type',
    'The content type is neither a core type (tilesets, sprites, prefabs, maps) nor one of the enabled modules.',
    'Run `flagstone docs content` for the types, or enable the module that adds it.',
  ),
  TWC034: c(
    'cli',
    'Unknown content ID',
    'No object of that type has the ID.',
    'Run `flagstone content list <type>` for the IDs.',
  ),
  TWC035: c(
    'cli',
    'Content file exists',
    '`content new` would replace an existing file.',
    'Pick another name, or pass --force to replace it.',
  ),

  TWC036: c(
    'cli',
    'Module folder exists',
    '`module new` would overwrite an existing modules/<id> folder.',
    'Pick another ID, or remove the folder first.',
  ),

  TWC037: c(
    'cli',
    'Folder not empty',
    '`flagstone new` only writes into a new or empty folder.',
    'Pick a new folder name, or empty the folder first.',
  ),
  TWC038: c(
    'cli',
    'Template missing',
    'The engine checkout has no game template (examples/template).',
    'Run flagstone from a complete Flagstone checkout.',
  ),

  TWC039: c(
    'cli',
    'No tests found',
    '`flagstone test` found no test file (tests/**/*.test.ts, modules/**/*.test.ts) matching the patterns.',
    'Put scenario tests in tests/<name>.test.ts, or pick a pattern from a test file name.',
  ),

  TWC040: c(
    'cli',
    'Type errors',
    "`flagstone test` type-checks the game's TypeScript (tsconfig.json) first, and found errors.",
    'Fix the types at the places listed (`flagstone docs module <id>` shows module APIs), or pass --no-typecheck.',
  ),

  // Art tools.
  TWA001: c(
    'art',
    'Bad tile size',
    "The tile size is not a whole number in the supported range, or differs from the game's tileSize.",
    "Pass a tile size from 4 to 256, such as --tile-size 32, equal to the game's tileSize for tilesets.",
  ),
  TWA002: c(
    'art',
    'Placeholder art failed',
    'Generating placeholder art failed (bad arguments or an unwritable folder).',
    'Usage: --tile-size <px> [--out <dir> | --game <game folder>] [--json]',
  ),
  TWA003: c(
    'art',
    'Image unreadable',
    'The image file is missing or is not a PNG the art tools can read.',
    'Check the path, or convert the image to PNG.',
  ),
  TWA004: c(
    'art',
    'Image does not fit the grid',
    'The image size is not a whole number of cells of the tile or frame size (with margin and spacing 0-2 for tilesets).',
    'Run `flagstone art inspect <png>` to see the grid it has; crop or pad the image, or use that size.',
  ),
  TWA005: c(
    'art',
    'Bad tile or frame list',
    'A list of tiles (--blocking, --opaque) or an animation spec (--anims) is malformed or names a cell the image does not have.',
    "Use numbers from the contact sheet of `flagstone art inspect`, e.g. --blocking 4,8-11 or --anims 'idle=0;walk=1-3@120'.",
  ),

  // Engine repository lint.
  TWB001: c(
    'boundaries',
    'Forbidden package import',
    'An engine package imports an engine package the dependency rules forbid.',
    'Move the code, or import through an allowed package (docs/02-architecture.md).',
  ),
  TWB002: c(
    'boundaries',
    'Engine imports a module',
    'An engine package imports a module; the core never knows about modules.',
    'Invert the dependency: let the module register with the engine.',
  ),
  TWB003: c(
    'boundaries',
    'Node built-in in browser code',
    'Code that runs in browsers (schema, protocol, sim, client) imports node:*.',
    'Move the code to server or cli, or pass the data in.',
  ),
  TWB004: c(
    'boundaries',
    'Restricted package',
    'A restricted third-party package (pixi.js, SQLite, Playwright) is used outside the packages allowed to use it.',
    'Move the code into the allowed package.',
  ),
  TWB005: c(
    'boundaries',
    'Relative import leaves the package',
    'A relative import reaches into another package.',
    'Import the other package by name.',
  ),
  TWB006: c(
    'boundaries',
    'Nondeterministic API in simulation',
    'Simulation code uses the wall clock or Math.random.',
    'Use ticks and world.rng.',
  ),
  TWB007: c(
    'boundaries',
    'Forbidden dependency',
    'A package.json declares a dependency the policy forbids.',
    'Remove it, or change the policy in tools/boundaries/src/policy.ts and say why.',
  ),
  TWB008: c(
    'boundaries',
    'Package missing from the policy',
    'An engine package is not listed in the boundaries policy.',
    'Add it to tools/boundaries/src/policy.ts.',
  ),
};

/** The catalogue entry for a code, or undefined. */
export function codeInfo(code: string): CodeInfo | undefined {
  return Object.hasOwn(PROBLEM_CODES, code) ? PROBLEM_CODES[code] : undefined;
}
