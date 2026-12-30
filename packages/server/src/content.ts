import type { ClientContent } from '@flagstone-engine/protocol';
import { dirOf, FILE_REF, findRefs, joinPath, type Project } from '@flagstone-engine/schema';
import type { z } from 'zod';

const url = (image: string, version: number): string =>
  `/game/assets/${image.split('/').map(encodeURIComponent).join('/')}${version === 0 ? '' : `?v=${version}`}`;

/**
 * The body of /game/content.json. Image paths are rewritten to
 * `/game/assets/<path>`, with `?v=<version>` after a hot reload so browsers
 * fetch changed images again.
 */
export function clientContent(
  project: Project,
  version = 0,
  contentTypes: Readonly<Record<string, z.ZodType>> = {},
  serverOnly: readonly string[] = [],
): ClientContent {
  const { config } = project;
  const byId = <T extends { id: string }>(a: T, b: T): number => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  return {
    id: config.id,
    name: config.name,
    tileSize: config.tileSize,
    tickRate: config.tickRate,
    roofHiding: config.roofHiding,
    allowDiagonal: config.allowDiagonal,
    minTiles: config.minTiles,
    mapText: config.mapText,
    windowButtons: config.windowButtons,
    uiTextScale: config.uiTextScale,
    tilesets: [...project.tilesets.values()].sort(byId).map((t) => ({
      id: t.id,
      image: url(t.imagePath, version),
      columns: t.columns,
      count: t.count,
      margin: t.margin,
      spacing: t.spacing,
      tiles: Object.fromEntries(
        Object.entries(t.tiles).map(([k, p]) => [
          k,
          {
            blocksMove: p.blocksMove,
            blocksSight: p.blocksSight,
            tall: p.tall,
            moveCost: p.moveCost,
            ...(p.animation === undefined ? {} : { animation: p.animation }),
            ...(p.properties === undefined ? {} : { properties: p.properties }),
          },
        ]),
      ),
    })),
    sprites: [...project.sprites.values()].sort(byId).map((s) => ({
      id: s.id,
      image: url(s.imagePath, version),
      frameWidth: s.frameWidth,
      frameHeight: s.frameHeight,
      anchor: s.anchor,
      animations: Object.fromEntries(
        Object.entries(s.animations).map(([k, a]) => [k, { frames: a.frames, ms: a.ms, loop: a.loop }]),
      ),
    })),
    content: Object.fromEntries(
      [...project.content.entries()]
        .filter(([type]) => !serverOnly.includes(type))
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([type, entries]) => [
          type,
          Object.fromEntries(
            [...entries.values()]
              .sort(byId)
              .map((e) => [e.id, withFileUrls(e.value, e.file, contentTypes[type], version)]),
          ),
        ]),
    ),
  };
}

/** The asset files a game may serve: the images its content names and its sound files, relative to the game folder. */
export function servableAssets(project: Project): Set<string> {
  return new Set([
    ...[...project.tilesets.values()].map((t) => t.imagePath),
    ...[...project.sprites.values()].map((s) => s.imagePath),
    ...project.assets,
  ]);
}

/** A content value with each `fileRef()` path (relative to its file) replaced by the file's URL. */
function withFileUrls(value: unknown, file: string, schema: z.ZodType | undefined, version: number): unknown {
  if (schema === undefined) return value;
  const refs = findRefs(schema, value).filter((r) => r.type === FILE_REF);
  if (refs.length === 0) return value;
  const out: unknown = structuredClone(value);
  for (const r of refs) {
    const path = joinPath(dirOf(file), r.id);
    if (path === null) continue;
    const keys = r.path.split('/').slice(1);
    const last = keys.pop();
    let at: unknown = out;
    for (const k of keys) at = typeof at === 'object' && at !== null ? Reflect.get(at, k) : undefined;
    if (last !== undefined && typeof at === 'object' && at !== null) Reflect.set(at, last, url(path, version));
  }
  return out;
}
