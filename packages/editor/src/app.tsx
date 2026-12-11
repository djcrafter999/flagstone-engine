import type { Renderer } from '@flagstone-engine/client';
import { type JSX, render } from 'preact';
import { useEffect, useRef } from 'preact/hooks';
import { EditorApi, LoginError } from './api.ts';
import { AdminPanel, MapPanel } from './live-panels.tsx';
import { isTyping, MapView } from './map-view.ts';
import { ContentPanel, EntitiesPanel, ProblemsPanel, TilesPanel } from './panels.tsx';
import { EditorStore, type Panel, type Tool } from './store.ts';
import { EDITOR_STYLE } from './style.ts';
import { clearOps, copyArea, pasteOps } from './tools.ts';

const TOOLS: readonly { tool: Tool; label: string; key: string; title: string }[] = [
  { tool: 'brush', label: 'Brush', key: 'b', title: 'Paint the picked tile or block (B)' },
  { tool: 'rect', label: 'Rect', key: 'r', title: 'Fill a rectangle with the brush (R)' },
  { tool: 'fill', label: 'Fill', key: 'f', title: 'Flood fill the area under the cursor (F)' },
  { tool: 'eraser', label: 'Erase', key: 'e', title: 'Clear tiles on the current layer (E)' },
  { tool: 'eyedropper', label: 'Pick', key: 'i', title: 'Pick a tile or drag to pick a block (I)' },
  { tool: 'select', label: 'Select', key: 's', title: 'Select an area; drag it to move; Ctrl+C/X/V, Delete (S)' },
  { tool: 'entity', label: 'Entity', key: 'n', title: 'Place, select and drag entities (N)' },
  { tool: 'stamp', label: 'Stamp', key: 'p', title: 'Stamp the chosen prefab (P)' },
];

const PANELS: readonly { panel: Panel; label: string; edit: boolean }[] = [
  { panel: 'tiles', label: 'Tiles', edit: true },
  { panel: 'entities', label: 'Entities', edit: true },
  { panel: 'content', label: 'Content', edit: true },
  { panel: 'map', label: 'Map', edit: true },
  { panel: 'problems', label: 'Problems', edit: true },
  { panel: 'admin', label: 'Admin', edit: false },
];

/** Tools that work on an instance target (only tile changes can go to one instance). */
const TILE_TOOLS = new Set<Tool>(['brush', 'rect', 'fill', 'eraser', 'eyedropper']);

function Toolbar({ store, view }: { store: EditorStore; view: () => MapView | null }): JSX.Element | null {
  const game = store.game.value;
  const map = store.map.value;
  const snap = store.snapshot.value;
  if (game === null || map === null || snap === null) return <div class="tw-ed-bar">Loading...</div>;
  const hidden = store.hiddenLayers.value;
  return (
    <div class="tw-ed-bar">
      <div class="tw-ed-group">
        <strong>{game.name}</strong>
        <select data-control="map" value={map.id} onChange={(e) => store.openMap(e.currentTarget.value)}>
          {game.maps.map((m) => (
            <option key={m.id} value={m.id}>
              {m.id}
            </option>
          ))}
        </select>
        <select
          data-control="floor"
          value={String(store.floor.value)}
          onChange={(e) => (store.floor.value = Number(e.currentTarget.value))}
          title="Floor"
        >
          {map.meta.floors.map((f) => (
            <option key={String(f)} value={String(f)}>
              floor {f}
            </option>
          ))}
        </select>
        <select
          data-control="target"
          value={store.target.value ?? ''}
          title="Edit the map template (every instance), or one running instance's tiles"
          onChange={(e) => void store.setTarget(e.currentTarget.value === '' ? null : e.currentTarget.value)}
        >
          <option value="">template</option>
          {(game.instances ?? [])
            .filter((i) => i.mapId === map.id)
            .map((i) => (
              <option key={i.key} value={i.key}>
                instance {i.instance} ({i.players} playing)
              </option>
            ))}
        </select>
      </div>
      <div class="tw-ed-group" title="Layer to paint; the checkbox shows or hides it">
        {map.meta.layers.map((l) => (
          <span key={l.id} class="tw-ed-row" style={{ gap: '2px' }}>
            <input
              type="checkbox"
              data-layer-visible={l.id}
              checked={!hidden.has(l.id)}
              onChange={(e) => {
                const next = new Set(hidden);
                if (e.currentTarget.checked) next.delete(l.id);
                else next.add(l.id);
                store.hiddenLayers.value = next;
              }}
            />
            <button
              type="button"
              data-layer={l.id}
              class={store.layer.value === l.id ? 'tw-ed-on' : ''}
              onClick={() => (store.layer.value = l.id)}
            >
              {l.id}
            </button>
          </span>
        ))}
      </div>
      <div class="tw-ed-group">
        {TOOLS.map((t) => (
          <button
            type="button"
            key={t.tool}
            data-tool={t.tool}
            title={
              store.target.value !== null && !TILE_TOOLS.has(t.tool)
                ? 'Only tile tools work on one instance; pick "template" for the rest.'
                : t.title
            }
            disabled={!store.canEdit.value || (store.target.value !== null && !TILE_TOOLS.has(t.tool))}
            class={store.tool.value === t.tool ? 'tw-ed-on' : ''}
            onClick={() => (store.tool.value = t.tool)}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div class="tw-ed-group">
        <select
          data-control="overlay"
          value={store.overlay.value}
          onChange={(e) => (store.overlay.value = e.currentTarget.value as 'none')}
          title="Overlay"
        >
          <option value="none">no overlay</option>
          <option value="collision">collision</option>
          <option value="sight">sight</option>
        </select>
        <button type="button" title="Zoom out" onClick={() => view()?.zoomBy(-1)}>
          -
        </button>
        <button type="button" title="Zoom in" onClick={() => view()?.zoomBy(1)}>
          +
        </button>
        <button type="button" title="Show the whole map" onClick={() => view()?.fit(map, game)}>
          Fit
        </button>
      </div>
      <div class="tw-ed-group">
        <button
          type="button"
          data-action="undo"
          disabled={!snap.canUndo}
          title={`Undo ${snap.undoLabel ?? ''} (Ctrl+Z)`}
          onClick={() => void store.undo()}
        >
          Undo
        </button>
        <button
          type="button"
          data-action="redo"
          disabled={!snap.canRedo}
          title={`Redo ${snap.redoLabel ?? ''} (Ctrl+Shift+Z)`}
          onClick={() => void store.undo(true)}
        >
          Redo
        </button>
      </div>
      <button
        type="button"
        data-action="play"
        title="Play here: open the game as a test character on the cursor's tile (G)"
        onClick={() => void playHere(store)}
      >
        Play here
      </button>
    </div>
  );
}

/** Opens the game in a new tab as a test character on the last cursor tile (06-editor.md: "Play here"). */
async function playHere(store: EditorStore): Promise<void> {
  const map = store.map.value;
  const at = store.cursor.value ?? store.lastCursor;
  if (map === null || at === null) {
    store.status.value = 'Point at a tile on the map first.';
    return;
  }
  const tab = window.open('about:blank', '_blank');
  const result = await store.api.play({ map: map.id, x: at.x, y: at.y, floor: store.floor.value });
  if (!result.ok) {
    tab?.close();
    store.status.value = result.message;
    return;
  }
  store.status.value = `Playing at (${at.x}, ${at.y}) on ${map.id}`;
  if (tab !== null) tab.location.href = new URL(result.url, window.location.href).href;
}

function Side({ store }: { store: EditorStore }): JSX.Element {
  const panel = store.panel.value;
  const count = store.snapshot.value?.problems.length ?? 0;
  return (
    <div class="tw-ed-side">
      <div class="tw-ed-tabs">
        {PANELS.filter((p) => store.canEdit.value || !p.edit).map((p) => (
          <button
            type="button"
            key={p.panel}
            data-panel-tab={p.panel}
            class={panel === p.panel ? 'tw-ed-on' : ''}
            onClick={() => (store.panel.value = p.panel)}
          >
            {p.label}
            {p.panel === 'problems' && count > 0 ? ` (${count})` : ''}
          </button>
        ))}
      </div>
      {panel === 'tiles' && <TilesPanel store={store} />}
      {panel === 'entities' && <EntitiesPanel store={store} />}
      {panel === 'content' && <ContentPanel store={store} />}
      {panel === 'problems' && <ProblemsPanel store={store} />}
      {panel === 'map' && <MapPanel store={store} />}
      {panel === 'admin' && <AdminPanel store={store} />}
    </div>
  );
}

function Status({ store }: { store: EditorStore }): JSX.Element {
  const c = store.cursor.value;
  const p = store.presence.value;
  const others = p === null ? [] : p.editors.filter((e) => e.session !== p.self);
  return (
    <div class="tw-ed-status">
      <span data-online={String(store.online.value)} title={store.online.value ? 'Connected' : 'Reconnecting'}>
        {store.online.value ? '\u25cf' : '\u25cb'} {store.api.account?.name ?? ''}
      </span>
      <span data-editors={others.map((e) => e.name).join(',')}>
        {others.map((e) => (
          <span key={e.session} style={{ color: e.color, marginRight: '6px' }}>
            {e.name}
          </span>
        ))}
      </span>
      <span data-status="" class={store.refused.value.length > 0 ? 'tw-ed-msg tw-ed-refused' : 'tw-ed-msg'}>
        {store.status.value}
      </span>
      <span>{store.busy.value ? 'saving...' : ''}</span>
      <span>{c === null ? '' : `(${c.x}, ${c.y})`}</span>
    </div>
  );
}

function App({ store, renderer }: { store: EditorStore; renderer: Renderer }): JSX.Element {
  const viewRef = useRef<HTMLDivElement>(null);
  const mapView = useRef<MapView | null>(null);
  useEffect(() => {
    if (viewRef.current === null) return;
    const v = new MapView(store, renderer, viewRef.current);
    mapView.current = v;
    void v.start();
    return () => v.destroy();
  }, []);
  return (
    <div class="tw-ed" data-active-tool={store.tool.value} data-active-panel={store.panel.value}>
      <Toolbar store={store} view={() => mapView.current} />
      <div class="tw-ed-view" ref={viewRef} data-editor-view="" />
      <Side store={store} />
      <Status store={store} />
    </div>
  );
}

/** Keyboard shortcuts: tools, undo / redo, copy / cut / paste / delete of the selection. */
function bindKeys(store: EditorStore): void {
  window.addEventListener('keydown', (e) => {
    if (isTyping(e)) return;
    const map = store.map.value;
    const ctrl = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();
    if (ctrl && key === 'z') {
      e.preventDefault();
      void store.undo(e.shiftKey);
      return;
    }
    if (ctrl && key === 'y') {
      e.preventDefault();
      void store.undo(true);
      return;
    }
    const sel = store.selection.value;
    const layers =
      map === null ? [] : store.selectAllLayers.value ? map.meta.layers.map((l) => l.id) : [store.layer.value];
    if (ctrl && (key === 'c' || key === 'x') && map !== null && sel !== null) {
      e.preventDefault();
      store.clip.value = copyArea(map, store.floor.value, layers, sel);
      if (key === 'x') void store.edit(clearOps(map, store.floor.value, layers, sel, true), 'Cut');
      store.status.value = `${key === 'x' ? 'Cut' : 'Copied'} ${sel.w}x${sel.h}`;
      return;
    }
    if (ctrl && key === 'v' && map !== null) {
      e.preventDefault();
      const clip = store.clip.value;
      const at = store.cursor.value ?? store.lastCursor ?? (sel === null ? null : { x: sel.x, y: sel.y });
      if (clip === null || at === null) return;
      void store.edit(pasteOps(map, store.floor.value, clip, at, false), 'Paste').then((ok) => {
        if (ok) store.selection.value = { x: at.x, y: at.y, w: clip.width, h: clip.height };
      });
      return;
    }
    if ((e.key === 'Delete' || e.key === 'Backspace') && map !== null) {
      if (store.tool.value === 'select' && sel !== null)
        void store.edit(clearOps(map, store.floor.value, layers, sel, true), 'Delete');
      else if (store.selectedEntity.value !== null) {
        const id = store.selectedEntity.value;
        void store.edit([{ op: 'removeEntity', mapId: map.id, id }], `Delete ${id}`).then((ok) => {
          if (ok) store.selectedEntity.value = null;
        });
      }
      return;
    }
    if (e.key === 'Escape') {
      store.selection.value = null;
      store.selectedEntity.value = null;
      return;
    }
    if (ctrl || e.altKey) return;
    if (key === 'g') {
      void playHere(store);
      return;
    }
    const tool = TOOLS.find((t) => t.key === key);
    if (tool !== undefined) store.tool.value = tool.tool;
  });
}

export interface StartEditorOptions {
  readonly container: HTMLElement;
  readonly renderer: Renderer;
  /** Defaults to the token in the page (`flagstone dev` serves it). */
  readonly api?: EditorApi;
}

/** A login form for a server without the dev token: resolves once a token was accepted. */
function askLogin(container: HTMLElement, api: EditorApi, message: string): Promise<void> {
  return new Promise((done) => {
    container.innerHTML = '';
    const form = document.createElement('form');
    form.className = 'tw-ed-login';
    form.innerHTML =
      '<h2>Flagstone editor</h2><p class="tw-ed-help">Log in with a moderator or admin account.</p>' +
      '<input name="username" placeholder="account" autocomplete="username">' +
      '<input name="password" type="password" placeholder="password" autocomplete="current-password">' +
      '<button type="submit">Log in</button><p class="tw-ed-refused" data-login-error=""></p>';
    const error = form.querySelector<HTMLElement>('[data-login-error]');
    if (error !== null) error.textContent = message;
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const data = new FormData(form);
      void api
        .login(String(data.get('username') ?? ''), String(data.get('password') ?? ''))
        .then(() => {
          container.innerHTML = '';
          done();
        })
        .catch((err: unknown) => {
          if (error !== null) error.textContent = err instanceof Error ? err.message : String(err);
        });
    });
    container.append(form);
  });
}

/**
 * Starts the editor (06-editor.md): in `flagstone dev` the page carries a
 * per-run token and logs in as an admin by name (`?name=`, default
 * `editor`); elsewhere it asks for a moderator or admin login. Then it
 * loads the game and joins the server as an editor session.
 */
export async function startEditor(options: StartEditorOptions): Promise<EditorStore> {
  const style = document.createElement('style');
  style.textContent = EDITOR_STYLE;
  document.head.append(style);
  const api = options.api ?? EditorApi.fromPage();
  let store = new EditorStore(api);
  let message = '';
  for (;;) {
    try {
      if (api.devToken !== null) {
        const name = new URLSearchParams(window.location.search).get('name') ?? 'editor';
        await api.devLogin(name);
      } else {
        const saved = EditorApi.savedToken();
        if (saved !== null && message === '') api.useToken(saved);
        else await askLogin(options.container, api, message);
      }
      await store.start();
      break;
    } catch (error) {
      if (!(error instanceof LoginError) || api.devToken !== null) {
        options.container.textContent = error instanceof Error ? error.message : String(error);
        throw error;
      }
      api.forgetToken();
      message = error.message;
      store = new EditorStore(api);
    }
  }
  if (store.game.value === null) {
    options.container.innerHTML = '';
    const pre = document.createElement('pre');
    pre.textContent = `The game does not load:\n${(store.snapshot.value?.problems ?? []).map((p) => `${p.code} ${p.file ?? ''} ${p.path}: ${p.message}`).join('\n')}\n\nFix it; the editor reloads when the files change.`;
    options.container.append(pre);
    setTimeout(() => window.location.reload(), 3000);
    return store;
  }
  bindKeys(store);
  render(<App store={store} renderer={options.renderer} />, options.container);
  options.container.dataset['ready'] = 'true';
  return store;
}
