import { analyzeMap, type Problem } from '@flagstone-engine/schema';
import { openProject, readProjectSource } from '@flagstone-engine/server';
import { type Io, reportProblems } from './output.ts';

/** True for a config in the first format (no longer supported) that holds maps and tilesets inline instead of in `content/`. */
export function isLegacyConfig(config: unknown): boolean {
  return typeof config === 'object' && config !== null && ('maps' in config || 'tilesets' in config);
}

/** What a check of a game folder found: every error and warning. */
export interface ValidateResult {
  readonly problems: Problem[];
}

/**
 * Loads and checks a game folder: schema and reference checks, then the
 * map checks of `map check` as warnings.
 */
export async function validateGame(dir: string): Promise<ValidateResult> {
  const read = await readProjectSource(dir);
  if ('problems' in read) return { problems: read.problems };
  if (isLegacyConfig(read.source.config))
    return {
      problems: [
        {
          code: 'TW1032',
          severity: 'error',
          file: read.source.configFile,
          path: '/',
          message: 'This config holds maps, tilesets or sprites inline, which is no longer read.',
          fix: 'Move them into content files (docs/03-content-and-maps.md); `flagstone map new` creates maps.',
        },
      ],
    };
  const opened = await openProject(dir);
  const problems = [...opened.problems];
  const hasErrors = problems.some((p) => p.severity === 'error');
  if (opened.project !== null && !hasErrors)
    for (const map of opened.project.maps.values()) problems.push(...analyzeMap(opened.project, map));
  return { problems };
}

/** `flagstone validate [dir]`: exits 1 if there is any error; warnings alone pass. */
export async function validate(dir: string, json: boolean, io: Io): Promise<number> {
  const result = await validateGame(dir);
  return reportProblems(io, json, result.problems);
}
