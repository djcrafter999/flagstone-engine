import type { MapId, Project } from '@flagstone-engine/schema';
import { type AsciiGameOptions, asciiGame as asciiSpec, projectOf } from '../../testkit/src/ascii-game.ts';

export interface AsciiProjectOptions extends Omit<AsciiGameOptions, 'config'> {
  readonly allowDiagonal?: boolean;
  readonly speedMs?: number;
}

/**
 * A project from ASCII rows (testkit's `asciiGame`): `#` wall, `.` floor,
 * `~` mud (moveCost 2), `=` window, space = empty.
 */
export function asciiGame(rows: readonly string[], options: AsciiProjectOptions = {}): Project {
  const { allowDiagonal, speedMs, ...rest } = options;
  return projectOf(
    asciiSpec(rows, {
      ...rest,
      config: { allowDiagonal: allowDiagonal ?? false, player: { sprite: 'test:hero', speedMs: speedMs ?? 200 } },
    }),
  );
}

export const START_MAP = 'test:map' as MapId;

export const ROOM = ['#######', '#.....#', '#.....#', '#..#..#', '#.....#', '#######'];
