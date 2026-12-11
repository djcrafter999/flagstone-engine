# 06 - Editor

The editor is the third way to author a game, after the CLI and hand-edited
files. It edits the same files and must never become the only way to do
something. It is built in M7 (offline) and M8 (live); nothing earlier
depends on it.

## One edit model

Every change is an **edit operation**: a small serializable object with an
inverse.

```
setTiles      {mapId, floor, layer, cells: [{x, y, tile}]}
addEntity     {mapId, entity}
updateEntity  {mapId, id, patch}
removeEntity  {mapId, id}
putContent    {type, id, value}
removeContent {type, id}
setMapProps   {mapId, patch}
```

Operations are defined in `packages/schema` and applied by one shared
function. The CLI map tools (M2) are built on the same operations, so the
editor adds a GUI to machinery that already exists and is already tested.

- **Undo/redo** is a stack of inverse operations per user.
- **Validation** runs on every operation; invalid operations are rejected
  with the same error codes as `flagstone validate`.

## Offline mode (M7)

`flagstone dev` serves the editor at `/editor`. The editor sends operations
to the local dev server, which applies them to the files on disk and hot
reloads the running dev world. Single user.

Features:

- Map view with pan/zoom, floor switcher, layer visibility.
- Tools: brush, rectangle, fill, eraser, eyedropper, select/move/copy,
  stamp prefab, save selection as prefab.
- Collision/sight overlay.
- Tileset panel: pick tiles, edit per-tile flags, animations and tags.
- Entity placement with property forms (spawners, portals, stairs,
  triggers, module entity types).
- Content browser: list/search/create/edit any content type through forms
  generated from the content schemas. Reference fields are pickers.
- Problems panel showing live validation results; clicking jumps to the
  object.
- "Play here": spawn a test character at the cursor in the dev world.

How it was built in M7 (decision 0045): the dev server kept a copy of the
game, applied operations with `applyOps`, refused ones that add `validate`
errors and wrote the touched files; the page talked to `/editor/api/*`
over HTTP. M8 moved this into the game server (live mode, below). Forms are generated from
JSON Schemas the server makes from the zod schemas; reference fields carry
`x-flagstone-ref`. Undo history is kept per editor tab on the server.
Shortcuts: B brush, R rectangle, F fill, E eraser, I eyedropper, S select,
N entities, P stamp, G play here, Ctrl+Z / Ctrl+Shift+Z, Ctrl+C / X / V,
Delete, Escape; middle or right drag (or Space + drag) pans, the wheel
zooms.

Generated forms are the default for every content type. Modules may ship
custom editors (`editor.ts`), e.g. node graphs for dialogue and quests;
those come after the generic forms work.

## Live mode (M8)

The editor connects to a running server as an editor session (decision
0046). Since M8 the editor in `flagstone dev` always runs this way; the
M7 HTTP edit endpoints and event stream are gone.

- **Login.** In `flagstone dev`, the page opened on the same machine logs
  in by name (`?name=ann`, default `editor`) and gets an admin session; a
  page from elsewhere shows a login form for a moderator or admin account.
  The page then loads the project over HTTP (`/editor/api/project`,
  `/schemas`, with the session token) and joins the game socket with
  `hello {mode: 'editor'}` (04). It reconnects by itself after a dev world
  rebuild.
- **Edits.** Operations go over the socket. The server queues them and
  applies them at the start of the next tick in arrival order, validates
  the result (an edit that adds an error changes nothing), updates the
  running world through the same path as hot reload (tiles, placed
  entities, tile flags, map settings; walkers on a tile that becomes
  blocking move to the nearest free tile), writes the touched files back to
  the game folder and appends the edit to the `edit_log` table. Players see
  the change as `tiles` messages and entity updates; other editors get an
  `edits` message. Map shape changes (size, floors, layers, tilesets) and
  new maps are saved and apply after a restart: TW1074, and `flagstone dev`
  rebuilds its world.
- **Who.** Admins edit. Moderators open the editor with only the admin
  panel (TW1073 for an edit). Players cannot join as editors.
- **Undo** is per account and tab on the server (200 steps). Files changed
  outside the editor (the CLI, a text editor, an agent) reach every editor
  as `projectChanged`; undo steps that touch them are dropped.
- **Target.** The picker in the status bar: "Template" (all instances
  change, and the files) or one running instance of the open map. An
  instance edit allows tile tools only, needs `persistence.tiles` on the
  map (TW1071), is stored as that instance's overrides and saved with it
  (TW1072 for other operations).
- **Collaboration.** Server order is authoritative; last write wins per
  cell or per property. Presence: other editors' cursors and selections
  are drawn in their colours, their names are in the status bar.
- **Safety.** Removing content that the running world uses (an item in a
  bag or on the ground, a living NPC) is refused with the list of users
  (TW1070); modules report users with `ctx.contentUsers`.
- **Map panel.** A form for `map.json` (persistence, instance policy from
  the game's policies, properties, and the shape) and "New map".
- **Admin panel.** Online players (go to, kick, mute 10 minutes, ban 1
  day), running instances with their policy and persistence, the audit
  log, the edit log and server stats (tick time percentiles, players,
  instances, entities, uptime), refreshed every 3 s.

Agents use the same channel in scenario tests: `world.editor(name)` in
testkit and `EditorBot` in bots (07).

## Technology

Same stack as the client: Vite, Preact, the `Renderer` interface for the map
view. The editor reuses the client's map rendering.
