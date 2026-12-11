import {
  CHUNK_SIZE,
  getTile,
  type MapDef,
  type PlacedEntity,
  type Problem,
  type Project,
  parseChunkKey,
} from '@flagstone-engine/schema';
import type { GameServer } from './game-server.ts';
import { loadGame, loadScripts, readProjectSource } from './project-files.ts';

/** What a reload did. */
export interface ReloadResult {
  /** Load and validation errors: nothing was applied. */
  readonly problems: Problem[];
  /** What changed in the running world, in words (`tiles of mygame:town`, `scripts`, ...). */
  readonly applied: string[];
  /** Changes that need a restart, in words; the rest was still applied. */
  readonly restart: string[];
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** The cells whose tile differs between two versions of a map (same size, floors and layers). */
function changedCells(
  before: MapDef,
  after: MapDef,
): { x: number; y: number; floor: number; layer: string; tile: number }[] {
  const out: { x: number; y: number; floor: number; layer: string; tile: number }[] = [];
  const keys = new Set([...before.chunks.keys(), ...after.chunks.keys()]);
  for (const key of keys) {
    const { floor, cx, cy } = parseChunkKey(key);
    for (const { id: layer } of after.meta.layers)
      for (let dy = 0; dy < CHUNK_SIZE; dy++)
        for (let dx = 0; dx < CHUNK_SIZE; dx++) {
          const x = cx * CHUNK_SIZE + dx;
          const y = cy * CHUNK_SIZE + dy;
          if (x >= after.meta.width || y >= after.meta.height) continue;
          const tile = getTile(after, floor, layer, x, y);
          if (tile !== getTile(before, floor, layer, x, y)) out.push({ x, y, floor, layer, tile });
        }
  }
  return out;
}

/** One cell of a template that changed. */
export interface TemplateCell {
  readonly x: number;
  readonly y: number;
  readonly floor: number;
  readonly layer: string;
}

/**
 * The world-side effects of changes to the server's project, shared by hot
 * reload and live edits (decision 0046). The project already holds the new
 * data; these tell the running instances and modules about it.
 */
export const worldSync = {
  /** Template tiles changed: every instance of the map shows them (unless it overrides the cell). */
  tiles(server: GameServer, mapId: string, cells: readonly TemplateCell[]): void {
    if (cells.length === 0) return;
    for (const instance of server.world.instances.list()) if (instance.mapId === mapId) instance.templateChanged(cells);
  },
  /** A map's placed entities changed from `before` (the map holds the new list). */
  placed(server: GameServer, mapId: string, before: readonly PlacedEntity[]): void {
    for (const instance of server.world.instances.list()) if (instance.mapId === mapId) instance.refreshFeatures();
    const map = server.project.maps.get(mapId);
    if (map !== undefined) server.modules.placedChanged(map.id, before, map.entities);
  },
  /** Tileset definitions changed: tile flags are recomputed everywhere. */
  tilesets(server: GameServer): void {
    for (const instance of server.world.instances.list()) instance.tilePropertiesChanged();
  },
};

/** What `applyProject` changes in the running world, and what it cannot. */
export interface ApplyProjectResult {
  readonly applied: string[];
  readonly restart: string[];
}

/**
 * Swaps a new version of the project into the running server
 * (03-content-and-maps.md, Hot reload): map tiles, placed entities,
 * tilesets, sprites, prefabs and module content. The config and map shape
 * (size, floors, layers, tilesets of a map, added or removed maps) need a
 * restart; everything else is still applied.
 */
export function applyProject(server: GameServer, next: Project): ApplyProjectResult {
  const live: Project = server.project;
  const applied: string[] = [];
  const restart: string[] = [];
  const { lingerMs: _a, ...liveServer } = live.config.server;
  const { lingerMs: _b, ...nextServer } = next.config.server;
  if (!same({ ...live.config, server: liveServer }, { ...next.config, server: nextServer }))
    restart.push('flagstone.config.ts');

  // Definitions first, so tiles and modules see the new ones.
  const swap = <V>(name: string, a: Map<string, V>, b: ReadonlyMap<string, V>): boolean => {
    if (same([...a], [...b])) return false;
    a.clear();
    for (const [k, v] of b) a.set(k, v);
    applied.push(name);
    return true;
  };
  const tilesetsChanged = swap('tilesets', live.tilesets, next.tilesets);
  swap('sprites', live.sprites, next.sprites);
  swap('prefabs', live.prefabs, next.prefabs);
  swap('images', live.images, next.images);
  for (const type of new Set([...live.content.keys(), ...next.content.keys()])) {
    let entries = live.content.get(type);
    if (entries === undefined) {
      entries = new Map();
      live.content.set(type, entries);
    }
    swap(type, entries, next.content.get(type) ?? new Map());
  }
  for (const [file, text] of next.sources) live.sources.set(file, text);
  if (tilesetsChanged) worldSync.tilesets(server);

  const mapIds = new Set([...live.maps.keys(), ...next.maps.keys()]);
  for (const id of [...mapIds].sort()) {
    const before = live.maps.get(id);
    const after = next.maps.get(id);
    if (before === undefined || after === undefined) {
      restart.push(`map ${id} ${before === undefined ? 'added' : 'removed'}`);
      continue;
    }
    if (!same(shape(before), shape(after))) {
      restart.push(`map ${id} (map.json)`);
      continue;
    }
    // Map settings that apply live (persistence, instance policy, properties).
    if (!same(before.meta, after.meta)) {
      const props = !same(before.meta.properties, after.meta.properties);
      before.meta = after.meta;
      if (props) server.mapPropertiesChanged(id);
      applied.push(`settings of ${id}`);
    }
    const cells = changedCells(before, after);
    if (cells.length > 0) {
      before.chunks.clear();
      for (const [key, layers] of after.chunks) before.chunks.set(key, layers);
      worldSync.tiles(server, id, cells);
      applied.push(`${cells.length} tile(s) of ${id}`);
    }
    if (!same(before.entities, after.entities)) {
      const was = before.entities;
      before.entities = after.entities;
      worldSync.placed(server, id, was);
      applied.push(`entities of ${id}`);
    }
  }
  return { applied, restart };
}

/** The parts of map.json that a running instance cannot change. */
const shape = (m: MapDef) => ({
  width: m.meta.width,
  height: m.meta.height,
  floors: m.meta.floors,
  layers: m.meta.layers,
  tilesets: m.meta.tilesets,
});

/**
 * Reads the game folder again and swaps what is safe into the running
 * server (`applyProject`). With load or validation errors nothing
 * changes. Scripts are always swapped; `changed` (game-relative paths)
 * says whether to report them, since a script's text does not show the
 * constants it uses.
 */
export async function reloadGame(
  server: GameServer,
  dir: string,
  changed: readonly string[] = [],
): Promise<ReloadResult> {
  const read = await readProjectSource(dir);
  if ('problems' in read) return { problems: read.problems, applied: [], restart: [] };
  const scripts = await loadScripts(dir);
  const loaded = loadGame(read.source, new Set(scripts.scripts.map((s) => s.id)));
  const errors = [...scripts.problems, ...loaded.problems].filter((p) => p.severity === 'error');
  const next = loaded.project;
  if (next === null || errors.length > 0) return { problems: errors, applied: [], restart: [] };
  const { applied, restart } = applyProject(server, next);
  const code = (list: readonly { id: string; run: unknown }[]): string[] =>
    list.map((s) => `${s.id}=${String(s.run)}`).sort();
  const differs = !same(code(server.world.scripts.all()), code(scripts.scripts));
  server.world.scripts.replace(scripts.scripts);
  if (differs || changed.some((f) => f.startsWith('scripts/'))) applied.push('scripts');
  return { problems: [], applied, restart };
}
