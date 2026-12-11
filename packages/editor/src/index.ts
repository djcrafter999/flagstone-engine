/**
 * The Flagstone editor and admin panel (06-editor.md). Served at
 * `/editor/`; it joins the running server as an editor session and sends
 * edit operations over the game socket (live mode, M8). In `flagstone
 * dev` the server also writes them to the game's files.
 */

export {
  type AdminQuery,
  EditorApi,
  type EditsMessage,
  LoginError,
  type PresenceMessage,
  type ProjectChangedMessage,
} from './api.ts';
export { type StartEditorOptions, startEditor } from './app.tsx';
export { defaultValue, fits, kindOf, REF, resolveSchema, variantIndex } from './json-schema.ts';
export {
  type EditorGame,
  type EditorMap,
  type EditorTileset,
  type EditResult,
  firstGids,
  resolveTile,
  type Schemas,
  type Snapshot,
  tileAt,
} from './model.ts';
export { EditorStore } from './store.ts';
export {
  type Brush,
  brushFrom,
  type Cell,
  type Clip,
  cellsOf,
  changedOnly,
  clearOps,
  clipToPrefab,
  copyArea,
  floodCells,
  freeEntityId,
  lineCells,
  moveOps,
  paintCells,
  pasteOps,
  prefabToClip,
  type Rect,
  rectBetween,
  singleBrush,
} from './tools.ts';

/** The npm name of this package. */
export const packageName = '@flagstone-engine/editor';
