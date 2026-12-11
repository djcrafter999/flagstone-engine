/**
 * Converts Tiled (.tmj/.tsj) maps to the Flagstone map format, and back
 * (decision 0018).
 */

export { exportTiled, type TiledExport, tiledProperties } from './export.ts';
export { importTiled, propsOf, slug, type TiledImportInput, type TiledImportResult } from './import.ts';

/** The npm name of this package. */
export const packageName = '@flagstone-engine/tiled-import';
