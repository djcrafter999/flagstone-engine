import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { getTile, type MapDef, type Project, resolveGid, type TilesetDef } from '@flagstone-engine/schema';
import { PNG } from 'pngjs';

/** What `renderMap` draws. Default: the map's first floor, everything on it, at normal size. */
export interface RenderOptions {
  readonly floor?: number;
  /** Draw `overhead` layers (roofs). Default true. */
  readonly roofs?: boolean;
  /** Outline placed entities. Default true. */
  readonly entities?: boolean;
  /** Whole-number zoom, nearest neighbour. Default 1. */
  readonly scale?: number;
}

const MARKERS: Record<string, readonly [number, number, number]> = {
  spawn_point: [40, 220, 90],
  portal: [230, 60, 220],
  stairs: [250, 210, 40],
  trigger: [60, 200, 230],
};

/**
 * Draws one floor of a map to a PNG: every layer in order
 * from the tileset images, then entity outlines. Reads tileset images from
 * the game folder `dir`.
 */
export function renderMap(dir: string, project: Project, map: MapDef, options: RenderOptions = {}): Buffer {
  return PNG.sync.write(renderMapImage(dir, project, map, options), { colorType: 6 });
}

/** `renderMap` without the PNG encoding: the RGBA image, for drawing more over it (effects). */
export function renderMapImage(dir: string, project: Project, map: MapDef, options: RenderOptions = {}): PNG {
  const ts = project.config.tileSize;
  const scale = options.scale ?? 1;
  const floor = options.floor ?? map.meta.floors[0] ?? 0;
  const out = new PNG({ width: map.meta.width * ts * scale, height: map.meta.height * ts * scale });
  const images = new Map<string, PNG>();
  const imageOf = (tileset: TilesetDef): PNG => {
    let png = images.get(tileset.id);
    if (png === undefined) {
      png = PNG.sync.read(readFileSync(join(dir, ...tileset.imagePath.split('/'))));
      images.set(tileset.id, png);
    }
    return png;
  };
  const blend = (dx: number, dy: number, r: number, g: number, b: number, a: number): void => {
    if (a === 0) return;
    for (let sy = 0; sy < scale; sy++)
      for (let sx = 0; sx < scale; sx++) {
        const x = dx * scale + sx;
        const y = dy * scale + sy;
        if (x < 0 || y < 0 || x >= out.width || y >= out.height) continue;
        const i = (y * out.width + x) * 4;
        const da = out.data[i + 3] ?? 0;
        const sa = a / 255;
        const oa = sa + (da / 255) * (1 - sa);
        const mix = (s: number, d: number): number =>
          oa === 0 ? 0 : Math.round((s * sa + d * (da / 255) * (1 - sa)) / oa);
        out.data[i] = mix(r, out.data[i] ?? 0);
        out.data[i + 1] = mix(g, out.data[i + 1] ?? 0);
        out.data[i + 2] = mix(b, out.data[i + 2] ?? 0);
        out.data[i + 3] = Math.round(oa * 255);
      }
  };
  for (const layer of map.meta.layers) {
    if (layer.pass === 'overhead' && options.roofs === false) continue;
    for (let y = 0; y < map.meta.height; y++)
      for (let x = 0; x < map.meta.width; x++) {
        const ref = resolveGid(project, map.meta.tilesets, getTile(map, floor, layer.id, x, y));
        if (ref === null) continue;
        const { tileset, index } = ref;
        const img = imageOf(tileset);
        const ox = tileset.margin + (index % tileset.columns) * (ts + tileset.spacing);
        const oy = tileset.margin + Math.floor(index / tileset.columns) * (ts + tileset.spacing);
        for (let py = 0; py < ts; py++)
          for (let px = 0; px < ts; px++) {
            if (ox + px >= img.width || oy + py >= img.height) continue;
            const i = ((oy + py) * img.width + ox + px) * 4;
            blend(
              x * ts + px,
              y * ts + py,
              img.data[i] ?? 0,
              img.data[i + 1] ?? 0,
              img.data[i + 2] ?? 0,
              img.data[i + 3] ?? 0,
            );
          }
      }
  }
  if (options.entities !== false)
    for (const e of map.entities) {
      if (e.floor !== floor) continue;
      const [r, g, b] = MARKERS[e.type] ?? [255, 255, 255];
      for (let i = 1; i < ts - 1; i++) {
        for (const [px, py] of [
          [i, 1],
          [i, ts - 2],
          [1, i],
          [ts - 2, i],
        ] as const)
          blend(e.x * ts + px, e.y * ts + py, r, g, b, 255);
      }
    }
  return out;
}
