import { firstGids, getTile, type MapDef, type Project, type TileProperties } from '@flagstone-engine/schema';
import type { TiledProperty } from './tiled.ts';

/** A map as Tiled files: the map, its tilesets and the images they need. */
export interface TiledExport {
  /** The .tmj content. Tilesets are referenced as `<name>.tsj` next to it. */
  readonly map: Record<string, unknown>;
  /** .tsj files by file name. */
  readonly tilesets: Readonly<Record<string, Record<string, unknown>>>;
  /** Images to copy next to the .tsj files: `from` project-relative, `to` a file name. */
  readonly images: { readonly from: string; readonly to: string }[];
}

/** Plain data as Tiled custom properties; objects become class properties. */
export function tiledProperties(values: Readonly<Record<string, unknown>>): TiledProperty[] {
  return Object.entries(values).map(([name, value]) => {
    if (typeof value === 'boolean') return { name, type: 'bool', value };
    if (typeof value === 'number') return { name, type: Number.isInteger(value) ? 'int' : 'float', value };
    if (typeof value === 'object' && value !== null) return { name, type: 'class', propertytype: '', value };
    return { name, type: 'string', value: String(value) };
  });
}

function tileProps(p: TileProperties): TiledProperty[] {
  const out: TiledProperty[] = [];
  if (p.blocksMove) out.push({ name: 'blocksMove', type: 'bool', value: true });
  if (p.blocksSight) out.push({ name: 'blocksSight', type: 'bool', value: true });
  if (p.moveCost !== 1) out.push({ name: 'moveCost', type: 'float', value: p.moveCost });
  if (p.tall) out.push({ name: 'tall', type: 'bool', value: true });
  if (p.tags.length > 0) out.push({ name: 'tags', type: 'string', value: p.tags.join(',') });
  return out;
}

const localName = (id: string): string => id.slice(id.indexOf(':') + 1);

/**
 * Writes a map as Tiled JSON, so it can be edited in Tiled and imported
 * again: one tile layer per floor and layer, named `f<floor>/<pass>/<id>`,
 * one object layer per floor with entities as objects whose class is the
 * entity type, and external .tsj tilesets with tile properties and
 * animations. `importTiled` of the result gives back the same map.
 */
export function exportTiled(project: Project, map: MapDef): TiledExport {
  const ts = project.config.tileSize;
  const { width, height, floors, layers } = map.meta;
  const firsts = firstGids(project, map.meta.tilesets);
  const tilesets: Record<string, Record<string, unknown>> = {};
  const images: { from: string; to: string }[] = [];
  const refs = map.meta.tilesets.map((id, i) => {
    const t = project.tilesets.get(id);
    const name = localName(id);
    if (t !== undefined) {
      const image = `${name}${/\.[A-Za-z0-9]+$/.exec(t.imagePath)?.[0] ?? '.png'}`;
      const info = project.images.get(t.imagePath);
      tilesets[`${name}.tsj`] = {
        type: 'tileset',
        name,
        image,
        ...(info === undefined || info === null ? {} : { imagewidth: info.width, imageheight: info.height }),
        columns: t.columns,
        tilecount: t.count,
        tilewidth: ts,
        tileheight: ts,
        margin: t.margin,
        spacing: t.spacing,
        tiles: Object.entries(t.tiles)
          .sort(([a], [b]) => Number(a) - Number(b))
          .map(([index, p]) => ({
            id: Number(index),
            ...(tileProps(p).length === 0 ? {} : { properties: tileProps(p) }),
            ...(p.animation === undefined
              ? {}
              : { animation: p.animation.map((f) => ({ tileid: f.tile, duration: f.ms })) }),
          }))
          .filter((tile) => Object.keys(tile).length > 1),
      };
      images.push({ from: t.imagePath, to: image });
    }
    return { firstgid: firsts[i] ?? 1, source: `${name}.tsj` };
  });
  let layerId = 1;
  let objectId = 1;
  const out: Record<string, unknown>[] = [];
  for (const floor of floors) {
    for (const layer of layers) {
      const data: number[] = [];
      for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data.push(getTile(map, floor, layer.id, x, y));
      out.push({
        id: layerId++,
        type: 'tilelayer',
        name: `f${floor}/${layer.pass}/${layer.id}`,
        width,
        height,
        x: 0,
        y: 0,
        visible: true,
        opacity: 1,
        data,
      });
    }
    const objects = map.entities
      .filter((e) => e.floor === floor)
      .map((e) => ({
        id: objectId++,
        name: e.id,
        class: e.type,
        x: e.x * ts,
        y: e.y * ts,
        width: ts,
        height: ts,
        rotation: 0,
        visible: true,
        ...(Object.keys(e.props).length === 0 ? {} : { properties: tiledProperties(e.props) }),
      }));
    if (objects.length > 0)
      out.push({
        id: layerId++,
        type: 'objectgroup',
        name: `f${floor}/objects`,
        x: 0,
        y: 0,
        visible: true,
        opacity: 1,
        objects,
      });
  }
  return {
    map: {
      type: 'map',
      version: '1.10',
      orientation: 'orthogonal',
      renderorder: 'right-down',
      infinite: false,
      width,
      height,
      tilewidth: ts,
      tileheight: ts,
      nextlayerid: layerId,
      nextobjectid: objectId,
      layers: out,
      tilesets: refs,
      ...(Object.keys(map.meta.properties).length === 0 ? {} : { properties: tiledProperties(map.meta.properties) }),
    },
    tilesets,
    images,
  };
}
