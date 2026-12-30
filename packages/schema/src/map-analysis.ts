import { lineOfPointer } from './json-locate.ts';
import type { Problem } from './problems.ts';
import { cellBlocksMove, getTile, type MapDef, type Project, resolveGid } from './project.ts';

/** A tile position on a floor. */
export interface Cell {
  readonly x: number;
  readonly y: number;
  readonly floor: number;
}

function stairsTarget(e: MapDef['entities'][number]): Cell | null {
  const to = e.props.to;
  if (typeof to !== 'object' || to === null || !('floor' in to) || typeof to.floor !== 'number') return null;
  const x = 'x' in to && typeof to.x === 'number' ? to.x : e.x;
  const y = 'y' in to && typeof to.y === 'number' ? to.y : e.y;
  return { x, y, floor: to.floor };
}

function portalTarget(e: MapDef['entities'][number]): (Cell & { map: string }) | null {
  const to = e.props.to;
  if (typeof to !== 'object' || to === null) return null;
  if (!('map' in to) || typeof to.map !== 'string' || !('x' in to) || !('y' in to)) return null;
  if (typeof to.x !== 'number' || typeof to.y !== 'number') return null;
  const floor = 'floor' in to && typeof to.floor === 'number' ? to.floor : 0;
  return { map: to.map, x: to.x, y: to.y, floor };
}

/**
 * Where players can enter a map: the game's start position, its spawn
 * points, and the arrival tiles of portals that lead to it.
 */
export function mapEntryPoints(project: Project, map: MapDef): Cell[] {
  const entries: Cell[] = [];
  if (project.config.startMap === map.id) entries.push(project.config.startPosition);
  for (const e of map.entities) if (e.type === 'spawn_point') entries.push(e);
  for (const other of project.maps.values())
    for (const e of other.entities) {
      if (e.type !== 'portal') continue;
      const to = portalTarget(e);
      if (to?.map === map.id) entries.push(to);
    }
  return entries;
}

const inside = (map: MapDef, c: Cell): boolean =>
  c.x >= 0 && c.y >= 0 && c.x < map.meta.width && c.y < map.meta.height && map.meta.floors.includes(c.floor);

/**
 * Walkable tiles reachable from the entry points, walking 4-way (8-way when
 * `allowDiagonal`, without cutting corners) and taking stairs.
 */
export function reachableCells(project: Project, map: MapDef, from: readonly Cell[]): Set<string> {
  const key = (c: Cell): string => `${c.floor}:${c.x},${c.y}`;
  const blocked = (c: Cell): boolean => !inside(map, c) || cellBlocksMove(project, map, c.floor, c.x, c.y);
  const stairs = new Map<string, Cell>();
  for (const e of map.entities) {
    const to = e.type === 'stairs' ? stairsTarget(e) : null;
    if (to !== null) stairs.set(key(e), to);
  }
  const dirs = project.config.allowDiagonal
    ? [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
        [1, 1],
        [1, -1],
        [-1, 1],
        [-1, -1],
      ]
    : [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ];
  const seen = new Set<string>();
  const queue: Cell[] = [];
  const visit = (c: Cell): void => {
    if (blocked(c) || seen.has(key(c))) return;
    seen.add(key(c));
    queue.push(c);
  };
  for (const c of from) visit(c);
  for (let i = 0; i < queue.length; i++) {
    const c = queue[i] as Cell;
    const to = stairs.get(key(c));
    if (to !== undefined) visit(to);
    for (const [dx = 0, dy = 0] of dirs) {
      const n = { x: c.x + dx, y: c.y + dy, floor: c.floor };
      if (dx !== 0 && dy !== 0 && (blocked({ ...c, x: n.x }) || blocked({ ...c, y: n.y }))) continue;
      visit(n);
    }
  }
  return seen;
}

/**
 * Map-level checks beyond schema validation, as warnings: no way in,
 * entities on blocked tiles, stairs landing on blocked tiles, and walkable
 * areas players cannot reach.
 */
export function analyzeMap(project: Project, map: MapDef): Problem[] {
  const problems: Problem[] = [];
  const entitiesFile = `${map.dir}/entities.json`;
  const mapFile = `${map.dir}/map.json`;
  const add = (code: string, file: string, path: string, message: string, fix: string): void => {
    const text = project.sources.get(file);
    const line = text === undefined ? undefined : lineOfPointer(text, path);
    problems.push({ code, severity: 'warning', file, path, ...(line === undefined ? {} : { line }), message, fix });
  };
  const entries = mapEntryPoints(project, map).filter((c) => inside(map, c));
  if (entries.length === 0)
    add(
      'TW1050',
      mapFile,
      '/',
      `Map '${map.id}' has no way in: no spawn point, start position or portal leads here.`,
      'Place a spawn_point (`flagstone map place`) or point a portal at this map.',
    );

  map.entities.forEach((e, i) => {
    if (!inside(map, e)) return;
    if (['spawn_point', 'stairs', 'portal'].includes(e.type) && cellBlocksMove(project, map, e.floor, e.x, e.y))
      add(
        'TW1051',
        entitiesFile,
        `/${i}`,
        `${e.type} '${e.id}' stands on a blocked tile (${e.x}, ${e.y}) floor ${e.floor}, so nobody can step on it.`,
        'Move the entity to a walkable tile, or clear the tile under it.',
      );
    const to = e.type === 'stairs' ? stairsTarget(e) : null;
    if (to !== null && inside(map, to) && cellBlocksMove(project, map, to.floor, to.x, to.y))
      add(
        'TW1052',
        entitiesFile,
        `/${i}/props/to`,
        `Stairs '${e.id}' land on a blocked tile (${to.x}, ${to.y}) floor ${to.floor}.`,
        'Point the stairs at a walkable tile on the other floor.',
      );
  });

  if (entries.length > 0) {
    const reached = reachableCells(project, map, entries);
    const done = new Set<string>(reached);
    for (const floor of map.meta.floors)
      for (let y = 0; y < map.meta.height; y++)
        for (let x = 0; x < map.meta.width; x++) {
          const k = `${floor}:${x},${y}`;
          if (done.has(k) || cellBlocksMove(project, map, floor, x, y) || !hasAnyTile(map, floor, x, y)) continue;
          // Measure this unreachable region.
          const region = reachableCells(project, map, [{ x, y, floor }]);
          for (const r of region) done.add(r);
          add(
            'TW1053',
            mapFile,
            '/',
            `${region.size} walkable tile(s) around (${x}, ${y}) floor ${floor} cannot be reached from any entry point.`,
            'Open a path (door, stairs, portal) to the area, or fill it with blocking tiles.',
          );
        }
  }
  return problems;
}

function hasAnyTile(map: MapDef, floor: number, x: number, y: number): boolean {
  return map.meta.layers.some((l) => getTile(map, floor, l.id, x, y) !== 0);
}

/** Which part of a map to show as text. */
export interface AsciiOptions {
  readonly floor?: number;
  /** Show this layer's tile IDs instead of the collision view. */
  readonly layer?: string;
  /** Crop: x, y, width, height. */
  readonly region?: { x: number; y: number; w: number; h: number };
}

/** A map as text: one string per row of tiles. */
export interface AsciiMap {
  readonly rows: string[];
  /** Character to meaning. */
  readonly legend: Record<string, string>;
}

const ENTITY_CHARS: Record<string, string> = { spawn_point: 'S', portal: 'P', stairs: '>', trigger: 'T' };
const TILE_CHARS = '123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';

/**
 * A text view of one floor. The collision view shows `.` walkable, `#`
 * blocked, a space for empty, and letters for entities; the layer view
 * gives each tile ID its own character.
 */
export function mapAscii(project: Project, map: MapDef, options: AsciiOptions = {}): AsciiMap {
  const floor = options.floor ?? map.meta.floors[0] ?? 0;
  const r = options.region ?? { x: 0, y: 0, w: map.meta.width, h: map.meta.height };
  const x1 = Math.max(0, r.x);
  const y1 = Math.max(0, r.y);
  const x2 = Math.min(map.meta.width, r.x + r.w);
  const y2 = Math.min(map.meta.height, r.y + r.h);
  const legend: Record<string, string> = {};
  const rows: string[] = [];
  const { layer } = options;
  if (layer === undefined) {
    const marks = new Map<string, string>();
    for (const e of map.entities)
      if (e.floor === floor) {
        const ch = ENTITY_CHARS[e.type] ?? 'E';
        marks.set(`${e.x},${e.y}`, ch);
        legend[ch] = ENTITY_CHARS[e.type] === undefined ? 'other entity' : e.type;
      }
    for (let y = y1; y < y2; y++) {
      let line = '';
      for (let x = x1; x < x2; x++) {
        const mark = marks.get(`${x},${y}`);
        const ch =
          mark ?? (!hasAnyTile(map, floor, x, y) ? ' ' : cellBlocksMove(project, map, floor, x, y) ? '#' : '.');
        if (mark === undefined) legend[ch] = ch === '#' ? 'blocked' : ch === '.' ? 'walkable' : 'empty';
        line += ch;
      }
      rows.push(line);
    }
  } else {
    const chars = new Map<number, string>([[0, ' ']]);
    for (let y = y1; y < y2; y++) {
      let line = '';
      for (let x = x1; x < x2; x++) {
        const gid = getTile(map, floor, layer, x, y);
        let ch = chars.get(gid);
        if (ch === undefined) {
          ch = TILE_CHARS[chars.size - 1] ?? '?';
          chars.set(gid, ch);
        }
        if (legend[ch] === undefined) {
          const ref = resolveGid(project, map.meta.tilesets, gid);
          legend[ch] = gid === 0 ? 'empty' : ref === null ? `${gid}` : `${gid} (${ref.tileset.id}/${ref.index})`;
        }
        line += ch;
      }
      rows.push(line);
    }
  }
  return { rows, legend };
}
