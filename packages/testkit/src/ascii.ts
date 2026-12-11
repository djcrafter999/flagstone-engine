import type { MapId } from '@flagstone-engine/schema';
import type { GameServer } from '@flagstone-engine/server';
import { Name, Position } from '@flagstone-engine/sim';

/**
 * One floor of a map (default: the start map) as text: `#` blocks movement, `.` is
 * walkable, entities on that floor are the first letter of their name (`@`
 * if unnamed). A legend follows.
 */
export function asciiMap(server: GameServer, floor = 0, map?: string): string {
  const mapId = (map ?? server.config.startMap) as MapId;
  const instance = server.world.instance(mapId);
  if (instance === undefined) return `(no running instance of ${mapId})`;
  const { grid, entities } = instance;
  const rows: string[][] = [];
  for (let y = 0; y < grid.height; y++) {
    const row: string[] = [];
    for (let x = 0; x < grid.width; x++) row.push(grid.blocksMove(x, y, floor) ? '#' : '.');
    rows.push(row);
  }
  const legend: string[] = [];
  for (const id of entities.with(Position)) {
    const p = entities.get(id, Position);
    if (p === undefined || p.floor !== floor) continue;
    const name = entities.get(id, Name)?.name;
    const mark = name?.[0] ?? '@';
    const row = rows[p.y];
    if (row !== undefined) row[p.x] = mark;
    legend.push(`${mark} = #${id} ${name ?? ''} at (${p.x}, ${p.y}) facing ${p.facing}`);
  }
  return [...rows.map((r) => r.join('')), ...legend].join('\n');
}
