import type { Problem } from '@flagstone-engine/schema';
import { CHUNK_SIZE } from '@flagstone-engine/schema';
import { computed, effect, signal } from '@preact/signals';
import type { EditorApi, EditsMessage, PresenceMessage, ProjectChangedMessage } from './api.ts';
import {
  chunkKeyOf,
  type EditOp,
  type EditorGame,
  type EditorMap,
  type EditResult,
  type Schemas,
  type Snapshot,
} from './model.ts';
import { type Brush, type Cell, type Clip, type Rect, singleBrush } from './tools.ts';

export type Tool = 'brush' | 'rect' | 'fill' | 'eraser' | 'eyedropper' | 'select' | 'entity' | 'stamp';
export type Overlay = 'none' | 'collision' | 'sight';
export type Panel = 'tiles' | 'entities' | 'content' | 'problems' | 'map' | 'admin';

/** One tile override of an instance. */
export interface Override {
  readonly x: number;
  readonly y: number;
  readonly floor: number;
  readonly layer: string;
  readonly tile: number;
}

/** What the content browser shows: a type and, optionally, one object of it. */
export interface ContentFocus {
  readonly type: string;
  readonly id: string | null;
}

/** The editor's state, as Preact signals, and the actions that change the game through the dev server. */
export class EditorStore {
  readonly api: EditorApi;
  readonly snapshot = signal<Snapshot | null>(null);
  readonly schemas = signal<Schemas | null>(null);
  readonly mapId = signal<string | null>(null);
  readonly floor = signal(0);
  readonly layer = signal('');
  readonly hiddenLayers = signal<ReadonlySet<string>>(new Set());
  readonly tool = signal<Tool>('brush');
  readonly brush = signal<Brush>(singleBrush(1));
  readonly overlay = signal<Overlay>('none');
  /** Select tool: the selected rectangle, and whether it covers every layer or only the current one. */
  readonly selection = signal<Rect | null>(null);
  readonly selectAllLayers = signal(true);
  readonly clip = signal<Clip | null>(null);
  readonly selectedEntity = signal<string | null>(null);
  /** Entity tool: the type a click places. */
  readonly placeType = signal('spawn_point');
  /** Stamp tool: the prefab a click stamps. */
  readonly stampPrefab = signal<string | null>(null);
  readonly cursor = signal<Cell | null>(null);
  /** The last tile the pointer was over (the cursor is null once it leaves the map view). */
  lastCursor: Cell | null = null;
  readonly panel = signal<Panel>('tiles');
  readonly contentFocus = signal<ContentFocus | null>(null);
  /** The tileset shown in the tileset panel and its selected tile (for properties). */
  readonly tilesetId = signal<string | null>(null);
  readonly tileIndex = signal<number | null>(null);
  /** The last message for the status line, and problems of the last refused edit. */
  readonly status = signal('');
  readonly refused = signal<readonly Problem[]>([]);
  /** Bumped when the map view should centre on `jumpTo`. */
  readonly jumpTo = signal<{ x: number; y: number; floor: number; n: number } | null>(null);
  readonly busy = signal(false);

  /** Live mode: the instance key edits go to (null: the map template), and that instance's overrides. */
  readonly target = signal<string | null>(null);
  readonly overrides = signal<readonly Override[]>([]);
  /** The other editors and where they point. */
  readonly presence = signal<PresenceMessage | null>(null);
  /** False while the connection to the server is down. */
  readonly online = signal(true);

  readonly game = computed<EditorGame | null>(() => this.snapshot.value?.game ?? null);
  /** The template of the open map. */
  readonly template = computed<EditorMap | null>(
    () => this.game.value?.maps.find((m) => m.id === this.mapId.value) ?? null,
  );
  /** The open map as the view shows it: the template, with the target instance's overrides on top. */
  readonly map = computed<EditorMap | null>(() => {
    const map = this.template.value;
    if (map === null || this.target.value === null) return map;
    return withOverrides(map, this.overrides.value);
  });
  /** Admins edit; moderators only get the admin panel. */
  readonly canEdit = signal(true);

  private queue: Promise<unknown> = Promise.resolve();

  constructor(api: EditorApi) {
    this.api = api;
  }

  /** Loads the game and the schemas, opens the editor session and listens to the other editors. */
  async start(): Promise<void> {
    await Promise.all([this.refresh(), this.api.schemas().then((s) => (this.schemas.value = s))]);
    const game = this.game.value;
    if (game === null) return;
    this.api.onEdits((m) => void this.onRemote(m));
    this.api.onPresence((m) => (this.presence.value = m));
    this.api.onProject((m) => void this.onProject(m));
    this.api.onStatus((online) => {
      this.online.value = online;
      if (!online) this.status.value = 'Disconnected from the server; reconnecting...';
    });
    await this.api.connect(game.id);
    this.canEdit.value = this.api.account?.role === 'admin';
    if (!this.canEdit.value) this.panel.value = 'admin';
    // Tell the other editors where this one points (at most every 100 ms).
    let last = '';
    let timer: ReturnType<typeof setTimeout> | undefined;
    effect(() => {
      const c = this.cursor.value;
      const sel = this.selection.value;
      const map = this.mapId.value;
      const floor = this.floor.value;
      const next = c === null || map === null ? null : { map, floor, x: c.x, y: c.y, selection: sel };
      const key = JSON.stringify(next);
      if (key === last) return;
      last = key;
      clearTimeout(timer);
      timer = setTimeout(() => this.api.cursor(next), 100);
    });
  }

  private async onProject(change: ProjectChangedMessage | null): Promise<void> {
    await this.refresh();
    if (change === null) {
      this.status.value = 'Reconnected.';
      return;
    }
    this.schemas.value = await this.api.schemas();
    this.status.value = `Changed on disk: ${change.external.join(', ')}${
      change.droppedSteps > 0 ? ` (${change.droppedSteps} undo step(s) dropped)` : ''
    }`;
  }

  /** Another editor's step: tile changes are patched in; anything else fetches the project again. */
  private async onRemote(m: EditsMessage): Promise<void> {
    if (!this.patch(m.ops as EditOp[], m.target?.instance ?? null)) await this.refresh();
    this.status.value = `${m.by}: ${m.ops.length} change(s)`;
  }

  /**
   * Applies `setTiles` operations to the local copy (the template, or the
   * target instance's overrides). False if the operations are of another
   * kind, so the caller fetches the project instead.
   */
  private patch(ops: readonly EditOp[], target: string | null): boolean {
    const snap = this.snapshot.value;
    const game = snap?.game;
    if (snap === undefined || snap === null || game === null || game === undefined) return false;
    if (!ops.every((o) => o.op === 'setTiles')) return false;
    if (target !== null) {
      if (target !== this.target.value) return true;
      const next = new Map(this.overrides.value.map((o) => [`${o.floor}:${o.x},${o.y}:${o.layer}`, o]));
      for (const op of ops)
        if (op.op === 'setTiles')
          for (const c of op.cells)
            next.set(`${op.floor}:${c.x},${c.y}:${op.layer}`, {
              x: c.x,
              y: c.y,
              floor: op.floor,
              layer: op.layer,
              tile: c.tile,
            });
      this.overrides.value = [...next.values()];
      return true;
    }
    const maps = game.maps.map((map) => {
      const mine = ops.filter((o) => o.op === 'setTiles' && o.mapId === map.id);
      if (mine.length === 0) return map;
      const chunks: Record<string, Record<string, number[]>> = {};
      for (const [k, layers] of Object.entries(map.chunks)) chunks[k] = { ...layers } as Record<string, number[]>;
      for (const op of mine) {
        if (op.op !== 'setTiles') continue;
        for (const c of op.cells) {
          const key = chunkKeyOf(op.floor, c.x, c.y);
          const layers = chunks[key] ?? {};
          chunks[key] = layers;
          const cells = [...(layers[op.layer] ?? new Array<number>(CHUNK_SIZE * CHUNK_SIZE).fill(0))];
          cells[(c.y % CHUNK_SIZE) * CHUNK_SIZE + (c.x % CHUNK_SIZE)] = c.tile;
          layers[op.layer] = cells;
        }
      }
      return { ...map, chunks };
    });
    this.snapshot.value = { ...snap, game: { ...game, maps } };
    return true;
  }

  /** Edits go to this instance's overrides (null: the template). Fetches its overrides. */
  async setTarget(key: string | null): Promise<void> {
    if (key === null) {
      this.target.value = null;
      this.overrides.value = [];
      return;
    }
    const data = await this.api.instance(key);
    this.overrides.value = data?.overrides ?? [];
    this.target.value = data === null ? null : key;
    if (data === null) this.status.value = `Instance ${key} is not running.`;
  }

  /** Fetches the game again and keeps the current map, floor and layer when they still exist. */
  async refresh(): Promise<void> {
    const snap = await this.api.project();
    this.snapshot.value = snap;
    const game = snap.game;
    if (game === null) return;
    const map =
      game.maps.find((m) => m.id === this.mapId.value) ?? game.maps.find((m) => m.id === game.startMap) ?? game.maps[0];
    if (map === undefined) return;
    if (map.id !== this.mapId.value) this.openMap(map.id);
    else {
      if (!map.meta.floors.includes(this.floor.value)) this.floor.value = map.meta.floors[0] ?? 0;
      if (!map.meta.layers.some((l) => l.id === this.layer.value)) this.layer.value = map.meta.layers[0]?.id ?? '';
    }
  }

  openMap(id: string): void {
    const map = this.game.value?.maps.find((m) => m.id === id);
    if (map === undefined) return;
    if (id !== this.mapId.value) void this.setTarget(null);
    this.mapId.value = id;
    this.floor.value = map.meta.floors.includes(0) ? 0 : (map.meta.floors[0] ?? 0);
    this.layer.value = map.meta.layers[0]?.id ?? '';
    this.hiddenLayers.value = new Set();
    this.selection.value = null;
    this.selectedEntity.value = null;
    const first = map.meta.tilesets[0] ?? null;
    if (this.tilesetId.value === null || !map.meta.tilesets.includes(this.tilesetId.value))
      this.tilesetId.value = first;
  }

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.queue.then(work, work);
    this.queue = next.catch(() => undefined);
    return next;
  }

  /** After an applied step: patch tile changes in (or fetch the project) and take the undo state. */
  private async applied(ops: readonly EditOp[], result: EditResult): Promise<void> {
    if (!this.patch(ops, this.target.value)) await this.refresh();
    const snap = this.snapshot.value;
    if (snap !== null)
      this.snapshot.value = {
        ...snap,
        canUndo: result.canUndo ?? snap.canUndo,
        canRedo: result.canRedo ?? snap.canRedo,
        version: result.version ?? snap.version,
        problems: result.problems.filter((p) => p.code !== 'TW1074'),
      };
  }

  /** Sends one undoable step. Resolves true if the server applied it. */
  edit(ops: readonly EditOp[], label: string): Promise<boolean> {
    if (ops.length === 0) return Promise.resolve(true);
    if (!this.canEdit.value) {
      this.status.value = 'Only admins edit; this account has the admin panel.';
      return Promise.resolve(false);
    }
    return this.serial(async () => {
      this.busy.value = true;
      try {
        const target = this.target.value;
        const result = await this.api.edit(ops, label, target === null ? null : { instance: target });
        if (!result.ok) {
          this.refused.value = result.problems;
          this.status.value = `${label} refused: ${result.problems.map((p) => `${p.code} ${p.message}`).join('; ')}`;
          return false;
        }
        this.refused.value = [];
        const note = result.problems.find((p) => p.code === 'TW1074');
        this.status.value = `${label}: ${(result.files ?? []).join(', ') || (target === null ? 'no file changed' : `instance ${target}`)}${note === undefined ? '' : ` (${note.message})`}`;
        await this.applied(ops, result);
        return true;
      } catch (error) {
        this.status.value = error instanceof Error ? error.message : String(error);
        return false;
      } finally {
        this.busy.value = false;
      }
    });
  }

  undo(redo = false): Promise<boolean> {
    return this.serial(async () => {
      const result = await this.api.step(redo);
      if (!result.ok) {
        this.status.value = result.problems.map((p) => p.message).join('; ');
        return false;
      }
      this.refused.value = [];
      this.status.value = `${redo ? 'Redone' : 'Undone'}: ${(result.files ?? []).join(', ')}`;
      // The step may have been on another target than the one shown: fetch everything.
      await this.refresh();
      if (this.target.value !== null) await this.setTarget(this.target.value);
      const snap = this.snapshot.value;
      if (snap !== null)
        this.snapshot.value = { ...snap, canUndo: result.canUndo ?? false, canRedo: result.canRedo ?? false };
      return true;
    });
  }

  /** Centres the map view on a cell (problems, entity list). */
  jump(x: number, y: number, floor: number): void {
    this.floor.value = floor;
    this.jumpTo.value = { x, y, floor, n: (this.jumpTo.value?.n ?? 0) + 1 };
  }
}

/** A map with an instance's tile overrides applied to its chunks. */
function withOverrides(map: EditorMap, overrides: readonly Override[]): EditorMap {
  if (overrides.length === 0) return map;
  const chunks: Record<string, Record<string, number[]>> = {};
  for (const [k, layers] of Object.entries(map.chunks)) chunks[k] = { ...layers } as Record<string, number[]>;
  const copied = new Set<string>();
  for (const o of overrides) {
    const key = chunkKeyOf(o.floor, o.x, o.y);
    const layers = chunks[key] ?? {};
    chunks[key] = layers;
    const id = `${key}|${o.layer}`;
    if (!copied.has(id)) {
      layers[o.layer] = [...(layers[o.layer] ?? new Array<number>(CHUNK_SIZE * CHUNK_SIZE).fill(0))];
      copied.add(id);
    }
    const cells = layers[o.layer];
    if (cells !== undefined) cells[(o.y % CHUNK_SIZE) * CHUNK_SIZE + (o.x % CHUNK_SIZE)] = o.tile;
  }
  return { ...map, chunks };
}
