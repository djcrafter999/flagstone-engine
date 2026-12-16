import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type ComputedEffects, type RasterFrame, rasterizeEffects } from '@flagstone-engine/client';
import type { ServerMessage } from '@flagstone-engine/protocol';
import type { EntityId } from '@flagstone-engine/schema';
import { CHUNK_SIZE, type MapDef, type Project } from '@flagstone-engine/schema';
import { clientContent } from '@flagstone-engine/server';
import type { AnyScriptDef } from '@flagstone-engine/sim';
import { TestWorld } from '@flagstone-engine/testkit';
import { PNG } from 'pngjs';
import type { EffectsRequest } from './effects-child.ts';

export interface EffectsOptions {
  /** Module IDs whose client parts run (empty: every enabled module). */
  readonly only: readonly string[];
  /** Admin commands run before rendering (`lighting:time 21:00`, `weather:set mygame:rain`). */
  readonly commands: readonly string[];
  /** Server time to render at, in ms after the world starts (particles and weather move with it). */
  readonly ms: number;
  readonly floor: number;
  readonly scale: number;
}

export class EffectsError extends Error {}

/**
 * Draws a map's effects over its render (decision 0047): runs the game's
 * server (with its scripts) for `ms` with a player on the map, collects what a client would
 * have (every entity of the instance, all tiles, the events the player
 * got), runs the client parts of the effect modules on it in a child
 * process (`--conditions=browser`, so the config imports client parts),
 * and rasterizes the effects in place.
 */
export async function drawEffects(
  dir: string,
  project: Project,
  scripts: readonly AnyScriptDef[],
  map: MapDef,
  image: PNG,
  options: EffectsOptions,
): Promise<string[]> {
  const world = new TestWorld(project, { scripts });
  let messages: ServerMessage[];
  let serverMs: number;
  let content: ReturnType<typeof clientContent>;
  try {
    const bot = await world.bot('render');
    if (map.id !== project.config.startMap) {
      const spot = entryPoint(map, options.floor);
      const moved = world.command(`teleport render ${spot.x} ${spot.y} ${options.floor} ${map.id}`);
      if (!moved.ok) throw new EffectsError(`Could not put a player on ${map.id}: ${moved.output}`);
    }
    for (const line of options.commands) {
      const r = world.command(line);
      if (!r.ok) throw new EffectsError(`'${line}' failed: ${r.output}`);
    }
    const ticks = Math.max(1, Math.round((options.ms * project.config.tickRate) / 1000) - world.tick);
    await world.advance({ ticks });
    const instance = world.server.world.instanceOf(bot.self().id as EntityId);
    if (instance === undefined) throw new EffectsError('The player did not arrive on the map.');
    serverMs = (world.tick * 1000) / project.config.tickRate;
    content = clientContent(project, 0, world.server.modules.contentTypes);
    const entities = instance.entities.ids().map((id) => ({
      id,
      c: Object.fromEntries(
        instance.entities
          .componentsOf(id)
          .filter(([def]) => def.sync === 'observers' || id === bot.self().id)
          .map(([def, value]) => [def.id, value]),
      ),
    }));
    const chunks: ServerMessage[] = [];
    const refs: { floor: number; cx: number; cy: number; hash: string }[] = [];
    for (const floor of map.meta.floors)
      for (let cy = 0; cy * CHUNK_SIZE < map.meta.height; cy++)
        for (let cx = 0; cx * CHUNK_SIZE < map.meta.width; cx++) {
          refs.push({ floor, cx, cy, hash: 'render' });
          chunks.push({
            t: 'chunk',
            floor,
            cx,
            cy,
            hash: 'render',
            layers: map.meta.layers.map((l) => ({
              id: l.id,
              tiles: Array.from({ length: CHUNK_SIZE * CHUNK_SIZE }, (_, i) => {
                const x = cx * CHUNK_SIZE + (i % CHUNK_SIZE);
                const y = cy * CHUNK_SIZE + Math.floor(i / CHUNK_SIZE);
                return x < map.meta.width && y < map.meta.height ? Math.max(0, instance.tileAt(x, y, floor, l.id)) : 0;
              }),
            })),
          });
        }
    const enter = bot.received.findLast((m) => m.t === 'enter');
    if (enter === undefined || enter.t !== 'enter') throw new EffectsError('The player got no map.');
    messages = [
      { ...enter, entities, chunkRefs: refs },
      ...chunks,
      ...bot.received.filter((m) => m.t === 'event' || m.t === 'mapProperties'),
    ];
  } finally {
    world.close();
  }
  const ts = project.config.tileSize;
  const view = {
    zoom: options.scale,
    originX: 0,
    originY: 0,
    width: map.meta.width * ts * options.scale,
    height: map.meta.height * ts * options.scale,
  };
  const request: EffectsRequest = {
    dir: resolve(dir),
    content,
    only: options.only,
    messages,
    serverMs,
    frame: {
      // Late enough that fades have finished.
      nowMs: 1_000_000,
      tileSize: ts,
      ...view,
      bounds: { x0: 0, y0: 0, x1: map.meta.width, y1: map.meta.height },
      mapId: map.id,
      floor: options.floor,
      highestFloor: options.floor,
      underRoof: false,
    },
  };
  // Built: effects-child.js next to this file; from source (tests): the .ts, which Node runs directly.
  const here = dirname(fileURLToPath(import.meta.url));
  const child = existsSync(join(here, 'effects-child.js'))
    ? join(here, 'effects-child.js')
    : join(here, 'effects-child.ts');
  const result = spawnSync(process.execPath, ['--conditions=browser', '--no-warnings', child], {
    input: JSON.stringify(request),
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
  });
  if (result.status !== 0)
    throw new EffectsError(`The client modules failed: ${(result.stderr || result.error?.message || '').trim()}`);
  const answer = JSON.parse(result.stdout) as { modules: string[]; effects: ComputedEffects; log: string[] };
  rasterizeEffects(image, answer.effects, { view, tileSize: ts, frame: spriteFrames(dir, project) });
  return answer.modules;
}

/** A tile to stand on: the map's first spawn point, or its centre. */
function entryPoint(map: MapDef, floor: number): { x: number; y: number } {
  const spawn = map.entities.find((e) => e.type === 'spawn_point' && e.floor === floor);
  return spawn ?? { x: Math.floor(map.meta.width / 2), y: Math.floor(map.meta.height / 2) };
}

/** Sprite frames for `sprite` items, read from the game's sprite images. */
function spriteFrames(dir: string, project: Project): (sprite: string, frame: number) => RasterFrame | undefined {
  const images = new Map<string, PNG>();
  return (id, frame) => {
    const sheet = project.sprites.get(id);
    if (sheet === undefined) return undefined;
    let image = images.get(id);
    if (image === undefined) {
      image = PNG.sync.read(readFileSync(join(dir, ...sheet.imagePath.split('/'))));
      images.set(id, image);
    }
    const columns = Math.max(1, Math.floor(image.width / sheet.frameWidth));
    return {
      image,
      sx: (frame % columns) * sheet.frameWidth,
      sy: Math.floor(frame / columns) * sheet.frameHeight,
      width: sheet.frameWidth,
      height: sheet.frameHeight,
    };
  };
}
