import { demoGameSpec, type GameFolderSpec, rows } from '../../testkit/src/game-folder.ts';
import type { ProjectSource } from '../src/index.ts';

export { rows };
export const sourceFiles = demoGameSpec;

export function toSource(spec: GameFolderSpec): ProjectSource {
  return {
    configFile: 'flagstone.config.ts',
    config: spec.config,
    files: new Map(
      Object.entries(spec.files).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v, null, 2)]),
    ),
    images: new Map(Object.entries(spec.images)),
  };
}
