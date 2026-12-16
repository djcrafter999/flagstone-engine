/**
 * The `flagstone` command: `dev`, `validate` and `map`.
 */

export {
  CaptureCheckError,
  type CaptureContext,
  type CapturePlayer,
  type CaptureScript,
  type CaptureTile,
  capture,
} from './capture-script.ts';
export { type CliResult, runCli, USAGE } from './cli.ts';
export { DEFAULT_CLIENT_DIR, type DevOptions, dev } from './dev.ts';
export { MAP_USAGE, mapCommand } from './map.ts';
export type { CliFailure, Io } from './output.ts';
export { type RenderOptions, renderMap } from './render.ts';
export { isLegacyConfig, type ValidateResult, validate, validateGame } from './validate.ts';

/** The npm name of this package. */
export const packageName = '@flagstone-engine/cli';
