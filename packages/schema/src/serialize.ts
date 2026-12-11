import { CHUNK_SIZE, type PlacedEntity, type TileProperties } from './content.ts';
import { chunkFilePath, type MapDef, type Project, parseChunkKey } from './project.ts';

/** Stable, 2-space JSON with a trailing newline. */
export function toJson(value: unknown): string {
  // Short arrays of numbers or strings stay on one line: "frames": [1, 2, 3].
  const text = JSON.stringify(value, null, 2).replace(
    /\[\n\s*((?:-?[\d.e+-]+|"[^"\n]*")(?:,\n\s*(?:-?[\d.e+-]+|"[^"\n]*"))*)\n\s*\]/g,
    (all, inner: string) => {
      const one = `[${inner.split(/,\n\s*/).join(', ')}]`;
      return one.length <= 72 ? one : all;
    },
  );
  return `${text}\n`;
}

/** A chunk file with one row per line, so diffs and hand edits stay readable. */
export function chunkText(map: MapDef, key: string): string | null {
  const data = map.chunks.get(key);
  if (data === undefined) return null;
  const layers = map.meta.layers.map((l) => l.id).filter((id) => data.get(id)?.some((t) => t !== 0) ?? false);
  if (layers.length === 0) return null;
  const parts = layers.map((id) => {
    const cells = data.get(id) ?? [];
    const rows: string[] = [];
    for (let r = 0; r < CHUNK_SIZE; r++)
      rows.push(`      [${cells.slice(r * CHUNK_SIZE, (r + 1) * CHUNK_SIZE).join(',')}]`);
    return `    ${JSON.stringify(id)}: [\n${rows.join(',\n')}\n    ]`;
  });
  return `{\n  "layers": {\n${parts.join(',\n')}\n  }\n}\n`;
}

function tileWithoutDefaults(p: TileProperties): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (p.blocksMove) out.blocksMove = true;
  if (p.blocksSight) out.blocksSight = true;
  if (p.moveCost !== 1) out.moveCost = p.moveCost;
  if (p.animation !== undefined) out.animation = p.animation;
  if (p.tall) out.tall = true;
  if (p.tags.length > 0) out.tags = p.tags;
  return out;
}

function entityWithoutDefaults(e: PlacedEntity): Record<string, unknown> {
  return {
    id: e.id,
    type: e.type,
    x: e.x,
    y: e.y,
    ...(e.floor === 0 ? {} : { floor: e.floor }),
    ...(Object.keys(e.props).length === 0 ? {} : { props: e.props }),
  };
}

/**
 * The text a project file should have now, or null if it should not exist.
 * Writers call this only for paths that edit operations touched, so
 * untouched hand-written files keep their formatting.
 */
export function fileText(project: Project, path: string): string | null {
  for (const t of project.tilesets.values()) {
    if (t.file !== path) continue;
    const tiles = Object.fromEntries(
      Object.entries(t.tiles)
        .sort(([a], [b]) => Number(a) - Number(b))
        .map(([k, v]) => [k, tileWithoutDefaults(v)] as const)
        .filter(([, v]) => Object.keys(v).length > 0),
    );
    return toJson({
      ...(t.$schema === undefined ? {} : { $schema: t.$schema }),
      image: t.image,
      columns: t.columns,
      count: t.count,
      ...(t.margin === 0 ? {} : { margin: t.margin }),
      ...(t.spacing === 0 ? {} : { spacing: t.spacing }),
      tiles,
    });
  }
  for (const s of project.sprites.values()) {
    if (s.file !== path) continue;
    const { id: _id, file: _file, imagePath: _img, ...rest } = s;
    const anchorIsDefault = s.anchor.x === 0.5 && s.anchor.y === 1;
    const { anchor: _anchor, ...withoutAnchor } = rest;
    return toJson(anchorIsDefault ? withoutAnchor : rest);
  }
  for (const p of project.prefabs.values()) {
    if (p.file !== path) continue;
    const { id: _id, file: _file, ...rest } = p;
    return toJson(rest);
  }
  for (const map of project.maps.values()) {
    if (!path.startsWith(`${map.dir}/`)) continue;
    if (path === `${map.dir}/map.json`) {
      const m = map.meta;
      return toJson({
        ...(m.$schema === undefined ? {} : { $schema: m.$schema }),
        width: m.width,
        height: m.height,
        floors: m.floors,
        tilesets: m.tilesets,
        layers: m.layers,
        ...(m.instancePolicy === 'shared' ? {} : { instancePolicy: m.instancePolicy }),
        ...(m.persistence.entities || m.persistence.tiles ? { persistence: m.persistence } : {}),
        ...(Object.keys(m.properties).length === 0 ? {} : { properties: m.properties }),
      });
    }
    if (path === `${map.dir}/entities.json`) {
      if (map.entities.length === 0) return null;
      return `[\n${map.entities.map((e) => `  ${JSON.stringify(entityWithoutDefaults(e))}`).join(',\n')}\n]\n`;
    }
    for (const key of map.chunks.keys()) {
      const { floor, cx, cy } = parseChunkKey(key);
      if (chunkFilePath(map, floor, cx, cy) === path) return chunkText(map, key);
    }
    return null;
  }
  // Module content: one object, or an array of objects in file order.
  for (const store of project.content.values()) {
    const entries = [...store.values()].filter((e) => e.file === path);
    if (entries.length === 0) continue;
    const single = entries.find((e) => e.path === '/' || e.path === '');
    if (single !== undefined) return toJson(single.raw);
    entries.sort((a, b) => Number(a.path.slice(1)) - Number(b.path.slice(1)));
    return toJson(entries.map((e) => e.raw));
  }
  return null;
}

/** Every file a map consists of now (for writing a new or removed map). */
export function mapFiles(map: MapDef): string[] {
  return [
    `${map.dir}/map.json`,
    `${map.dir}/entities.json`,
    ...[...map.chunks.keys()].map((key) => {
      const { floor, cx, cy } = parseChunkKey(key);
      return chunkFilePath(map, floor, cx, cy);
    }),
  ];
}
