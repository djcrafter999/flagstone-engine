import { CHUNK_SIZE, type ClientContent, type WorldMirror } from '@flagstone-engine/protocol';

/** The current map as client modules see it (`ctx.map()`). */
export interface ClientMapInfo {
  readonly id: string;
  readonly instance: string;
  readonly width: number;
  readonly height: number;
  readonly floors: readonly number[];
  readonly tileSize: number;
  /** The map's `properties` (lighting, weather, music...); module-owned keys are checked by `validate`. */
  readonly properties: Readonly<Record<string, unknown>>;
}

/** A loaded tile whose tileset gives it a module property (`ctx.tilesWith(key)`). */
export interface TileWithProperty {
  readonly x: number;
  readonly y: number;
  readonly floor: number;
  readonly value: unknown;
}

/** The map the mirror is on, or null before `enter`. */
export function mapInfo(mirror: WorldMirror, instance: string): ClientMapInfo | null {
  const map = mirror.map;
  if (map === null || mirror.mapId === null) return null;
  return {
    id: mirror.mapId,
    instance,
    width: map.width,
    height: map.height,
    floors: map.floors,
    tileSize: map.tileSize,
    properties: map.properties,
  };
}

/**
 * Finds tiles with a tile property: per global tile ID of the map, the
 * value under `properties[key]`, then every loaded chunk scanned for those
 * IDs. Cached until the mirror's tiles change.
 */
export class TilePropertyIndex {
  private readonly cache = new Map<string, { version: number; mapId: string | null; tiles: TileWithProperty[] }>();

  private readonly mirror: WorldMirror;
  private readonly content: () => ClientContent | null;

  constructor(mirror: WorldMirror, content: () => ClientContent | null) {
    this.mirror = mirror;
    this.content = content;
  }

  tilesWith(key: string): readonly TileWithProperty[] {
    const mirror = this.mirror;
    const cached = this.cache.get(key);
    if (cached !== undefined && cached.version === mirror.tileVersion && cached.mapId === mirror.mapId)
      return cached.tiles;
    const tiles = this.scan(key);
    this.cache.set(key, { version: mirror.tileVersion, mapId: mirror.mapId, tiles });
    return tiles;
  }

  private scan(key: string): TileWithProperty[] {
    const map = this.mirror.map;
    const content = this.content();
    if (map === null || content === null) return [];
    const values = new Map<number, unknown>();
    let gid = 1;
    for (const id of map.tilesets) {
      const tileset = content.tilesets.find((t) => t.id === id);
      if (tileset === undefined) break;
      for (const [index, props] of Object.entries(tileset.tiles)) {
        const value = props.properties?.[key];
        if (value !== undefined) values.set(gid + Number(index), value);
      }
      gid += tileset.count;
    }
    if (values.size === 0) return [];
    const out: TileWithProperty[] = [];
    for (const ref of this.mirror.chunkRefs()) {
      const chunk = this.mirror.chunk(ref.floor, ref.cx, ref.cy);
      if (chunk === undefined) continue;
      for (const layer of chunk.layers)
        layer.tiles.forEach((tile, i) => {
          const value = tile === 0 ? undefined : values.get(tile);
          if (value === undefined) return;
          out.push({
            x: ref.cx * CHUNK_SIZE + (i % CHUNK_SIZE),
            y: ref.cy * CHUNK_SIZE + Math.floor(i / CHUNK_SIZE),
            floor: ref.floor,
            value,
          });
        });
    }
    return out;
  }
}
