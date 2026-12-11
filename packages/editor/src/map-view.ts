import { type Renderer, type RendererChunk, tileTable } from '@flagstone-engine/client';
import { CHUNK_SIZE, type EditOp } from '@flagstone-engine/schema';
import { effect } from '@preact/signals';
import { defaultValue } from './json-schema.ts';
import { cellBlocks, type EditorGame, type EditorMap, tileAt } from './model.ts';
import type { EditorStore } from './store.ts';
import {
  brushFrom,
  type Cell,
  cellsOf,
  changedOnly,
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

const ZOOMS = [0.25, 0.5, 1, 2, 3, 4, 6, 8];

/** Marker colours by placed entity type; module types get the last one. */
const ENTITY_COLORS: Readonly<Record<string, string>> = {
  spawn_point: '#7cff7c',
  portal: '#c77dff',
  stairs: '#ffd166',
  trigger: '#ff9f1c',
  npc_spawner: '#ff6b6b',
  pvp_zone: '#ff4d6d',
};
const OTHER_COLOR = '#4cc9f0';

type Gesture =
  | { kind: 'paint'; erase: boolean; last: Cell; cells: Map<number, { x: number; y: number; tile: number }> }
  | { kind: 'rect'; start: Cell; now: Cell }
  | { kind: 'pick'; start: Cell; now: Cell }
  | { kind: 'select'; start: Cell; now: Cell }
  | { kind: 'move'; start: Cell; now: Cell; rect: Rect }
  | { kind: 'entity'; id: string; start: Cell; now: Cell }
  | { kind: 'pan'; x: number; y: number; cx: number; cy: number };

/**
 * The map view: draws the open map with the game's renderer (06-editor.md:
 * the editor reuses the client's rendering), shows entities, overlays,
 * the selection and tool previews, and turns pointer gestures into edit
 * operations.
 */
export class MapView {
  private readonly store: EditorStore;
  private readonly renderer: Renderer;
  private readonly root: HTMLElement;
  private camera = { x: 0, y: 0 };
  private zoomIndex = 4;
  private gesture: Gesture | null = null;
  private spaceDown = false;
  private assetsKey = '';
  private drawnMap = '';
  private drawnTable = '';
  private readonly drawnChunks = new Map<string, string>();
  private drawnEntities = new Set<string>();
  private drawnSprites = new Set<number>();
  /** Tiles painted by the gesture in progress, shown before the server has them: layer -> cell index -> tile. */
  private preview = new Map<string, Map<number, number>>();
  private readonly disposers: (() => void)[] = [];
  private frame = 0;
  private ready = false;

  constructor(store: EditorStore, renderer: Renderer, root: HTMLElement) {
    this.store = store;
    this.renderer = renderer;
    this.root = root;
  }

  async start(): Promise<void> {
    await this.renderer.init(this.root);
    this.ready = true;
    this.bindInput();
    this.disposers.push(
      effect(() => {
        const game = this.store.game.value;
        const map = this.store.map.value;
        // Read everything the drawing depends on, so the effect runs again when it changes.
        const floor = this.store.floor.value;
        const hidden = this.store.hiddenLayers.value;
        void this.store.overlay.value;
        void this.store.selection.value;
        void this.store.selectedEntity.value;
        if (game !== null && map !== null) void this.draw(game, map, floor, hidden);
      }),
      effect(() => {
        const p = this.store.presence.value;
        const mapId = this.store.mapId.value;
        const floor = this.store.floor.value;
        this.drawPresence(p, mapId, floor);
      }),
      effect(() => {
        const j = this.store.jumpTo.value;
        if (j !== null) this.camera = { x: j.x, y: j.y };
      }),
    );
    const loop = (now: number): void => {
      this.renderer.setCamera(this.camera.x, this.camera.y, this.zoom());
      this.renderer.render(now);
      this.frame = requestAnimationFrame(loop);
    };
    this.frame = requestAnimationFrame(loop);
  }

  destroy(): void {
    cancelAnimationFrame(this.frame);
    for (const d of this.disposers) d();
    this.renderer.destroy();
  }

  private zoom(): number {
    return ZOOMS[this.zoomIndex] ?? 1;
  }

  /** Zooms one step in (+1) or out (-1). */
  zoomBy(step: number): void {
    this.zoomIndex = Math.min(ZOOMS.length - 1, Math.max(0, this.zoomIndex + step));
    this.root.dataset['zoom'] = String(this.zoom());
  }

  /** Puts the whole map in view. */
  fit(map: EditorMap, game: EditorGame): void {
    const rect = this.root.getBoundingClientRect();
    const fits = (z: number): boolean =>
      map.meta.width * game.tileSize * z <= rect.width && map.meta.height * game.tileSize * z <= rect.height;
    let index = 0;
    for (let i = 0; i < ZOOMS.length; i++) if (fits(ZOOMS[i] ?? 1)) index = i;
    this.zoomIndex = Math.min(index, 5);
    this.camera = { x: (map.meta.width - 1) / 2, y: (map.meta.height - 1) / 2 };
    this.root.dataset['zoom'] = String(this.zoom());
  }

  private async draw(game: EditorGame, map: EditorMap, floor: number, hidden: ReadonlySet<string>): Promise<void> {
    if (!this.ready) return;
    const assetsKey = JSON.stringify([
      game.tileSize,
      game.tilesets.map((t) => t.image),
      game.sprites.map((s) => s.image),
    ]);
    if (assetsKey !== this.assetsKey) {
      this.assetsKey = assetsKey;
      await this.renderer.loadAssets(game.tileSize, game.tilesets, game.sprites);
      this.drawnTable = '';
    }
    const table = tileTable(game.tilesets, map.meta.tilesets);
    const tableKey = JSON.stringify([map.id, table]);
    if (tableKey !== this.drawnTable || this.drawnMap !== map.id) {
      if (this.drawnMap !== map.id) this.fit(map, game);
      this.renderer.setMap(table);
      this.drawnTable = tableKey;
      this.drawnMap = map.id;
      this.drawnChunks.clear();
    }
    this.renderer.setVisibleFloors(floor);
    this.drawChunks(map, hidden);
    this.drawEntities(game, map);
    this.drawOverlay(game, map, floor);
    this.drawSelection(floor);
    this.root.dataset['map'] = map.id;
    this.root.dataset['floor'] = String(floor);
    this.root.dataset['version'] = String(this.store.snapshot.value?.version ?? 0);
  }

  private chunkLayers(map: EditorMap, key: string, hidden: ReadonlySet<string>): RendererChunk['layers'] {
    const [cx = 0, cy = 0] = (key.split('/')[1] ?? '0_0').split('_').map(Number);
    const stored = map.chunks[key] ?? {};
    return map.meta.layers
      .filter((l) => !hidden.has(l.id))
      .map((l) => {
        const tiles = [...(stored[l.id] ?? new Array<number>(CHUNK_SIZE * CHUNK_SIZE).fill(0))];
        const painted = this.preview.get(l.id);
        if (painted !== undefined)
          for (const [index, tile] of painted) {
            const x = index % map.meta.width;
            const y = Math.floor(index / map.meta.width);
            if (Math.floor(x / CHUNK_SIZE) === cx && Math.floor(y / CHUNK_SIZE) === cy)
              tiles[(y % CHUNK_SIZE) * CHUNK_SIZE + (x % CHUNK_SIZE)] = tile;
          }
        return { pass: l.pass, tiles };
      });
  }

  private drawChunks(map: EditorMap, hidden: ReadonlySet<string>): void {
    const keys = new Set<string>();
    for (const floor of map.meta.floors)
      for (let cy = 0; cy * CHUNK_SIZE < map.meta.height; cy++)
        for (let cx = 0; cx * CHUNK_SIZE < map.meta.width; cx++) keys.add(`${floor}/${cx}_${cy}`);
    for (const key of [...this.drawnChunks.keys()])
      if (!keys.has(key)) {
        const [f = 0, rest = '0_0'] = key.split('/');
        const [cx = 0, cy = 0] = rest.split('_').map(Number);
        this.renderer.removeChunk(Number(f), cx, cy);
        this.drawnChunks.delete(key);
      }
    for (const key of keys) {
      const layers = this.chunkLayers(map, key, hidden);
      const text = JSON.stringify(layers);
      if (this.drawnChunks.get(key) === text) continue;
      this.drawnChunks.set(key, text);
      const [f = '0', rest = '0_0'] = key.split('/');
      const [cx = 0, cy = 0] = rest.split('_').map(Number);
      this.renderer.setChunk({ floor: Number(f), cx, cy, size: CHUNK_SIZE, layers });
    }
  }

  private drawEntities(game: EditorGame, map: EditorMap): void {
    const keys = new Set<string>();
    const sprites = new Set<number>();
    const selected = this.store.selectedEntity.value;
    map.entities.forEach((e, i) => {
      const key = `entity:${e.id}`;
      keys.add(key);
      const color = selected === e.id ? '#ffffff' : (ENTITY_COLORS[e.type] ?? OTHER_COLOR);
      // Area entities (a pvp_zone) have `width` and `height` props: show the whole rectangle.
      const w = typeof e.props['width'] === 'number' ? e.props['width'] : 1;
      const h = typeof e.props['height'] === 'number' ? e.props['height'] : 1;
      this.renderer.setMarker?.(key, {
        x: e.x,
        y: e.y,
        w,
        h,
        floor: e.floor,
        color,
        fill: w * h > 1 ? 0.12 : 0.25,
        label: e.id,
      });
      // Spawners show their NPC's sprite, spawn points the player's.
      const npc = e.type === 'npc_spawner' && typeof e.props['npc'] === 'string' ? e.props['npc'] : undefined;
      const raw = npc === undefined ? undefined : game.content['npcs']?.find((n) => n.id === npc)?.raw;
      const sprite =
        e.type === 'spawn_point'
          ? game.playerSprite
          : typeof raw === 'object' && raw !== null && 'sprite' in raw && typeof raw.sprite === 'string'
            ? raw.sprite
            : undefined;
      if (sprite !== undefined) {
        sprites.add(i + 1);
        this.renderer.setSprite(i + 1, { x: e.x, y: e.y, floor: e.floor, spriteId: sprite, frame: 0 });
      }
    });
    for (const key of this.drawnEntities) if (!keys.has(key)) this.renderer.setMarker?.(key, null);
    for (const id of this.drawnSprites) if (!sprites.has(id)) this.renderer.removeSprite(id);
    this.drawnEntities = keys;
    this.drawnSprites = sprites;
  }

  private drawnPresence = new Set<string>();

  /** Other editors' cursors and selections on this map and floor, in their colours, with their names. */
  private drawPresence(p: EditorStore['presence']['value'], mapId: string | null, floor: number): void {
    if (!this.ready) return;
    const keys = new Set<string>();
    for (const e of p?.editors ?? []) {
      if (e.session === p?.self || e.cursor === null || e.cursor.map !== mapId || e.cursor.floor !== floor) continue;
      const k = `presence:${e.session}`;
      keys.add(k);
      this.renderer.setMarker?.(k, { x: e.cursor.x, y: e.cursor.y, floor, color: e.color, fill: 0.35, label: e.name });
      if (e.cursor.selection !== null) {
        keys.add(`${k}:sel`);
        this.renderer.setMarker?.(`${k}:sel`, { ...e.cursor.selection, floor, color: e.color, fill: 0.08 });
      }
    }
    for (const k of this.drawnPresence) if (!keys.has(k)) this.renderer.setMarker?.(k, null);
    this.drawnPresence = keys;
    this.root.dataset['presence'] = [...keys].filter((k) => !k.endsWith(':sel')).join(',');
  }

  private drawOverlay(game: EditorGame, map: EditorMap, floor: number): void {
    const overlay = this.store.overlay.value;
    const cells: Cell[] = [];
    if (overlay !== 'none')
      for (let y = 0; y < map.meta.height; y++)
        for (let x = 0; x < map.meta.width; x++)
          if (cellBlocks(game, map, floor, x, y, overlay === 'collision' ? 'blocksMove' : 'blocksSight'))
            cells.push({ x, y });
    this.renderer.markTiles('overlay', floor, cells, overlay === 'sight' ? '#3080ff' : '#ff3030');
    this.root.dataset['overlay'] = `${overlay}:${cells.length}`;
  }

  private drawSelection(floor: number): void {
    const g = this.gesture;
    let rect: Rect | null = this.store.selection.value;
    if (g?.kind === 'move') rect = { ...g.rect, x: g.rect.x + g.now.x - g.start.x, y: g.rect.y + g.now.y - g.start.y };
    if (g?.kind === 'select' || g?.kind === 'pick') rect = rectBetween(g.start, g.now);
    this.renderer.setMarker?.(
      'selection',
      rect === null ? null : { ...rect, floor, color: g?.kind === 'pick' ? '#ffd166' : '#ffffff', fill: 0.15 },
    );
    this.root.dataset['selection'] = rect === null ? '' : `${rect.x},${rect.y},${rect.w},${rect.h}`;
    const preview: Cell[] = g?.kind === 'rect' ? cellsOf(rectBetween(g.start, g.now)) : [];
    this.renderer.markTiles('preview', floor, preview, '#ffffff');
  }

  private redrawNow(): void {
    const game = this.store.game.value;
    const map = this.store.map.value;
    if (game !== null && map !== null) void this.draw(game, map, this.store.floor.value, this.store.hiddenLayers.value);
  }

  private cellAt(e: PointerEvent | MouseEvent): Cell {
    const rect = this.renderer.canvas.getBoundingClientRect();
    return this.renderer.screenToTile(e.clientX - rect.left, e.clientY - rect.top);
  }

  private bindInput(): void {
    const canvas = this.renderer.canvas;
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    canvas.addEventListener('pointerdown', (e) => {
      canvas.setPointerCapture(e.pointerId);
      const cell = this.cellAt(e);
      if (e.button === 1 || e.button === 2 || this.spaceDown) {
        this.gesture = { kind: 'pan', x: e.clientX, y: e.clientY, cx: this.camera.x, cy: this.camera.y };
        return;
      }
      if (e.button === 0) this.begin(cell);
    });
    canvas.addEventListener('pointermove', (e) => {
      const cell = this.cellAt(e);
      const c = this.store.cursor.value;
      if (c === null || c.x !== cell.x || c.y !== cell.y) {
        this.store.cursor.value = cell;
        this.store.lastCursor = cell;
        this.root.dataset['cursor'] = `${cell.x},${cell.y}`;
      }
      this.continue(cell, e);
    });
    canvas.addEventListener('pointerup', (e) => void this.end(this.cellAt(e)));
    canvas.addEventListener('pointerleave', () => {
      this.store.cursor.value = null;
    });
    canvas.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        this.zoomBy(e.deltaY < 0 ? 1 : -1);
      },
      { passive: false },
    );
    window.addEventListener('keydown', (e) => {
      if (e.code === 'Space' && !isTyping(e)) this.spaceDown = true;
    });
    window.addEventListener('keyup', (e) => {
      if (e.code === 'Space') this.spaceDown = false;
    });
  }

  private addPaint(g: Extract<Gesture, { kind: 'paint' }>, cells: readonly Cell[]): void {
    const map = this.store.map.value;
    if (map === null) return;
    const brush = g.erase ? singleBrush(0) : this.store.brush.value;
    const layer = this.store.layer.value;
    let painted = this.preview.get(layer);
    if (painted === undefined) {
      painted = new Map();
      this.preview.set(layer, painted);
    }
    for (const c of paintCells(map, brush, cells, { tiled: false })) {
      g.cells.set(c.y * map.meta.width + c.x, c);
      painted.set(c.y * map.meta.width + c.x, c.tile);
    }
    this.redrawNow();
  }

  private begin(cell: Cell): void {
    const store = this.store;
    const map = store.map.value;
    const game = store.game.value;
    if (map === null || game === null) return;
    const floor = store.floor.value;
    const layer = store.layer.value;
    switch (store.tool.value) {
      case 'brush':
      case 'eraser': {
        const g: Gesture = { kind: 'paint', erase: store.tool.value === 'eraser', last: cell, cells: new Map() };
        this.gesture = g;
        this.addPaint(g, [cell]);
        return;
      }
      case 'rect':
        this.gesture = { kind: 'rect', start: cell, now: cell };
        this.redrawNow();
        return;
      case 'eyedropper':
        this.gesture = { kind: 'pick', start: cell, now: cell };
        return;
      case 'fill': {
        const area = floodCells(map, floor, layer, cell);
        const cells = changedOnly(
          map,
          floor,
          layer,
          paintCells(map, store.brush.value, area, { tiled: true, origin: cell }),
        );
        void store.edit(cells.length === 0 ? [] : [{ op: 'setTiles', mapId: map.id, floor, layer, cells }], 'Fill');
        return;
      }
      case 'select': {
        const sel = store.selection.value;
        if (sel !== null && cell.x >= sel.x && cell.y >= sel.y && cell.x < sel.x + sel.w && cell.y < sel.y + sel.h) {
          this.gesture = { kind: 'move', start: cell, now: cell, rect: sel };
          return;
        }
        this.gesture = { kind: 'select', start: cell, now: cell };
        this.redrawNow();
        return;
      }
      case 'entity': {
        const hit = [...map.entities].reverse().find((en) => en.x === cell.x && en.y === cell.y && en.floor === floor);
        if (hit !== undefined) {
          store.selectedEntity.value = hit.id;
          store.panel.value = 'entities';
          this.gesture = { kind: 'entity', id: hit.id, start: cell, now: cell };
          return;
        }
        if (cell.x < 0 || cell.y < 0 || cell.x >= map.meta.width || cell.y >= map.meta.height) return;
        const type = store.placeType.value;
        const schema = store.schemas.value?.entities[type];
        const props = schema === undefined ? {} : defaultValue(schema, schema, (t) => refIds(game, t));
        const id = freeEntityId(map, type.replace(/^npc_/, ''));
        void store
          .edit(
            [
              {
                op: 'addEntity',
                mapId: map.id,
                entity: {
                  id,
                  type,
                  x: cell.x,
                  y: cell.y,
                  floor,
                  props: typeof props === 'object' && props !== null ? (props as Record<string, unknown>) : {},
                },
              },
            ],
            `Place ${type}`,
          )
          .then((ok) => {
            if (ok) {
              store.selectedEntity.value = id;
              store.panel.value = 'entities';
            }
          });
        return;
      }
      case 'stamp': {
        const id = store.stampPrefab.value;
        const prefab = game.prefabs.find((p) => p.id === id);
        if (prefab === undefined) {
          store.status.value = 'Pick a prefab in the Tiles panel first.';
          return;
        }
        const { clip, missing } = prefabToClip(game, map, prefab.value);
        if (missing.length > 0) store.status.value = `Stamp skips what this map lacks: ${missing.join(', ')}`;
        void store.edit(pasteOps(map, floor, clip, cell, false), `Stamp ${prefab.id}`);
        return;
      }
    }
  }

  private continue(cell: Cell, e: PointerEvent): void {
    const g = this.gesture;
    if (g === null) return;
    if (g.kind === 'pan') {
      const ts = (this.store.game.value?.tileSize ?? 16) * this.zoom();
      this.camera = { x: g.cx - (e.clientX - g.x) / ts, y: g.cy - (e.clientY - g.y) / ts };
      return;
    }
    if (g.kind === 'paint') {
      if (g.last.x === cell.x && g.last.y === cell.y) return;
      this.addPaint(g, lineCells(g.last, cell));
      g.last = cell;
      return;
    }
    if (g.now.x === cell.x && g.now.y === cell.y) return;
    g.now = cell;
    if (g.kind === 'entity') {
      const map = this.store.map.value;
      if (map !== null)
        this.renderer.setMarker?.(`entity:${g.id}`, {
          x: cell.x,
          y: cell.y,
          floor: this.store.floor.value,
          color: '#ffffff',
          fill: 0.4,
          label: g.id,
        });
      return;
    }
    this.drawSelection(this.store.floor.value);
  }

  private async end(cell: Cell): Promise<void> {
    const g = this.gesture;
    this.gesture = null;
    const store = this.store;
    const map = store.map.value;
    if (g === null || map === null) return;
    const floor = store.floor.value;
    const layer = store.layer.value;
    switch (g.kind) {
      case 'pan':
        return;
      case 'paint': {
        const cells = changedOnly(map, floor, layer, [...g.cells.values()]);
        const ops: EditOp[] = cells.length === 0 ? [] : [{ op: 'setTiles', mapId: map.id, floor, layer, cells }];
        await store.edit(ops, g.erase ? 'Erase' : 'Brush');
        this.preview.clear();
        this.redrawNow();
        return;
      }
      case 'rect': {
        const area = cellsOf(rectBetween(g.start, cell));
        const cells = changedOnly(
          map,
          floor,
          layer,
          paintCells(map, store.brush.value, area, { tiled: true, origin: g.start }),
        );
        this.renderer.markTiles('preview', floor, [], '#ffffff');
        await store.edit(
          cells.length === 0 ? [] : [{ op: 'setTiles', mapId: map.id, floor, layer, cells }],
          'Rectangle',
        );
        return;
      }
      case 'pick': {
        const r = rectBetween(g.start, cell);
        const brush = brushFrom(map, floor, layer, r);
        store.brush.value = brush;
        store.tool.value = 'brush';
        const one = r.w === 1 && r.h === 1;
        store.status.value = one
          ? `Picked tile ${tileAt(map, floor, layer, r.x, r.y)}`
          : `Picked a ${r.w}x${r.h} block of ${layer}`;
        this.drawSelection(floor);
        return;
      }
      case 'select': {
        const r = rectBetween(g.start, cell);
        store.selection.value = r;
        this.drawSelection(floor);
        return;
      }
      case 'move': {
        const dx = cell.x - g.start.x;
        const dy = cell.y - g.start.y;
        const layers = store.selectAllLayers.value ? map.meta.layers.map((l) => l.id) : [layer];
        const ok = await store.edit(moveOps(map, floor, layers, g.rect, dx, dy), 'Move selection');
        if (ok) store.selection.value = { ...g.rect, x: g.rect.x + dx, y: g.rect.y + dy };
        this.drawSelection(floor);
        return;
      }
      case 'entity': {
        if (cell.x === g.start.x && cell.y === g.start.y) return;
        const ok = await store.edit(
          [{ op: 'updateEntity', mapId: map.id, id: g.id, patch: { x: cell.x, y: cell.y } }],
          `Move ${g.id}`,
        );
        if (!ok) this.redrawNow();
        return;
      }
    }
  }
}

/** IDs a reference field can pick: content of a type, maps, sprites, ... */
export function refIds(game: EditorGame, type: string): string[] {
  switch (type) {
    case 'maps':
      return game.maps.map((m) => m.id);
    case 'tilesets':
      return game.tilesets.map((t) => t.id);
    case 'sprites':
      return game.sprites.map((s) => s.id);
    case 'prefabs':
      return game.prefabs.map((p) => p.id);
    case 'scripts':
      return [...game.scripts];
    default:
      return (game.content[type] ?? []).map((e) => e.id);
  }
}

/** True when the key goes to a text field, not the editor's shortcuts. */
export function isTyping(e: KeyboardEvent): boolean {
  const t = e.target;
  return (
    t instanceof HTMLElement &&
    (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)
  );
}
