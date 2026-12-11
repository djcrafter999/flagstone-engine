import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Problem } from '@flagstone-engine/schema';
import { readProjectSource } from '@flagstone-engine/server';
import { isModuleDef, type ModuleDef } from '@flagstone-engine/sim';

/** What the authoring commands learn from a game folder without loading its content. */
export interface GameInfo {
  readonly dir: string;
  /** The game ID, when the config has one. */
  readonly id: string | undefined;
  /** Enabled modules in config order (definitions only; configs unchecked). */
  readonly modules: readonly ModuleDef[];
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

/** The module definitions listed in a config's `modules`, skipping entries that are not modules. */
export function configModules(config: unknown): ModuleDef[] {
  const entries = isRecord(config) && Array.isArray(config.modules) ? config.modules : [];
  const defs: ModuleDef[] = [];
  for (const entry of entries) {
    const value: unknown = Array.isArray(entry) ? entry[0] : entry;
    if (isModuleDef(value)) defs.push(value);
    else if (isRecord(value) && isModuleDef(value.def)) defs.push(value.def);
  }
  return defs;
}

/**
 * Reads a game's config. Returns null when the folder has no config (the
 * commands then describe the core alone), or the config's load problems.
 */
export async function readGameInfo(dir: string): Promise<GameInfo | null | { problems: Problem[] }> {
  const root = resolve(dir);
  if (!existsSync(join(root, 'flagstone.config.ts'))) return null;
  const read = await readProjectSource(root);
  if ('problems' in read) return read;
  const config = read.source.config;
  const id = isRecord(config) && typeof config.id === 'string' ? config.id : undefined;
  return { dir: root, id, modules: configModules(config) };
}
