import type { Direction, Step } from '@flagstone-engine/sim';
import type { RendererTileDef } from './renderer.ts';

/** Sprite animation data as the client receives it in /game/content.json. */
export interface AnimationDef {
  readonly frames: readonly number[];
  readonly ms: number;
  readonly loop: boolean;
}

const FACING_FALLBACK: Record<Direction, Direction> = {
  north: 'north',
  south: 'south',
  east: 'east',
  west: 'west',
  northeast: 'east',
  southeast: 'east',
  northwest: 'west',
  southwest: 'west',
};

/**
 * Picks the animation for a state and facing: `walk_east`, then
 * `walk_<cardinal>`, then `walk`; returns undefined if none exists.
 */
export function pickAnimation(
  animations: Readonly<Record<string, AnimationDef>>,
  state: string,
  facing: Direction,
): AnimationDef | undefined {
  return (
    animations[`${state}_${facing}`] ??
    animations[`${state}_${FACING_FALLBACK[facing]}`] ??
    animations[state] ??
    animations.idle
  );
}

/** The frame to show `elapsedMs` into an animation. With `still`, a loop stays on its first frame. */
export function frameAt(animation: AnimationDef, elapsedMs: number, still = false): number {
  if (still && animation.loop) return animation.frames[0] ?? 0;
  const count = animation.frames.length;
  const index = Math.floor(Math.max(0, elapsedMs) / animation.ms);
  const i = animation.loop ? index % count : Math.min(index, count - 1);
  return animation.frames[i] ?? 0;
}

/**
 * Where to draw an entity: on its tile, or between `from` and `to` while
 * a step is in progress. `progress` is 0..1 of the step's duration.
 */
export function interpolate(
  position: { x: number; y: number },
  step: Step | null,
  progress: number,
): { x: number; y: number } {
  if (step === null) return { x: position.x, y: position.y };
  const p = Math.min(1, Math.max(0, progress));
  return { x: step.from.x + (step.to.x - step.from.x) * p, y: step.from.y + (step.to.y - step.from.y) * p };
}

/**
 * Rounds a world-pixel coordinate to the nearest device pixel when the
 * world is drawn `scale` device pixels per world pixel (zoom x resolution).
 * Moving sprites and the camera snap to the same grid, so the followed
 * player keeps a fixed place on screen and moves as smoothly as the map
 * scrolls, instead of jumping a whole art pixel (zoom device pixels) at a time.
 */
export function snapToDevice(worldPx: number, scale: number): number {
  return scale > 0 ? Math.round(worldPx * scale) / scale : worldPx;
}

/**
 * The art pixel of a frame that stands on the tile, for an anchor given as
 * a fraction: whole pixels, so every texel lands on whole device pixels
 * (an anchor of 0.6 on a 32 px frame would otherwise be 19.2 px).
 */
export function anchorPixels(frameSize: number, anchor: number): number {
  return Math.round(frameSize * anchor);
}

/**
 * Largest integer zoom that shows at least `minTiles` tiles across and `minDown` down (default: the same
 * number, so the shorter side decides). Never less than 1, so a small view can show fewer.
 */
export function fitZoom(
  viewWidth: number,
  viewHeight: number,
  tileSize: number,
  minTiles = 12,
  minDown = minTiles,
): number {
  return Math.max(1, Math.floor(Math.min(viewWidth / (tileSize * minTiles), viewHeight / (tileSize * minDown))));
}

const KEYS: Record<string, Direction> = {
  KeyW: 'north',
  ArrowUp: 'north',
  KeyS: 'south',
  ArrowDown: 'south',
  KeyA: 'west',
  ArrowLeft: 'west',
  KeyD: 'east',
  ArrowRight: 'east',
};

/** The direction a key code steps in, if any. */
export function directionForKey(code: string): Direction | undefined {
  return KEYS[code];
}

/** What `shouldSendStep` decides from: the current step and what is still under way. */
export interface StepTiming {
  /** An intent is waiting for its ack or reject. */
  readonly awaiting: boolean;
  /** Steps already queued on the server after the current one. */
  readonly pathLength: number;
  /** Time left in the current step, or null when standing still. */
  readonly remainingMs: number | null;
  /** How early to send the next step so it is queued before the current one ends. */
  readonly leadMs: number;
}

/**
 * How early (ms before the current step ends, as the client sees it) a held
 * key sends its next step. The step must reach the server, and wait for a
 * tick, before the current one ends there; the client sees the step start a
 * one-way delay late. So the lead covers one intent round trip (send to ack,
 * which includes the wait for a tick) plus a tick of margin, and at least
 * half a step. It never exceeds the step: a step can only be queued once the
 * current one has begun.
 */
export function stepLeadMs(stepMs: number, tickMs: number, roundTripMs: number): number {
  return Math.min(stepMs, Math.max(tickMs, stepMs / 2, roundTripMs + tickMs));
}

/**
 * Whether a held key should send its next step now. Sending as soon as the
 * previous step is acknowledged would queue a second tile on every short
 * tap, so mid-step the next step waits until the current one nearly ends.
 */
export function shouldSendStep(t: StepTiming): boolean {
  if (t.awaiting || t.pathLength > 0) return false;
  return t.remainingMs === null || t.remainingMs <= t.leadMs;
}

/** A tileset as `content.json` describes it, as far as drawing tiles needs. */
export interface TilesetInfo {
  readonly id: string;
  readonly count: number;
  readonly tiles: Readonly<
    Record<string, { readonly tall: boolean; readonly animation?: readonly { tile: number; ms: number }[] }>
  >;
}

/**
 * How each global tile ID of a map draws: IDs count from 1 through the
 * map's tilesets in order (as in map files); 0 is empty.
 */
export function tileTable(
  tilesets: readonly TilesetInfo[],
  mapTilesets: readonly string[],
): (RendererTileDef | undefined)[] {
  const table: (RendererTileDef | undefined)[] = [undefined];
  for (const id of mapTilesets) {
    const tileset = tilesets.find((t) => t.id === id);
    if (tileset === undefined) break;
    for (let index = 0; index < tileset.count; index++) {
      const props = tileset.tiles[String(index)];
      table.push({
        tileset: id,
        index,
        tall: props?.tall ?? false,
        ...(props?.animation === undefined || props.animation.length === 0 ? {} : { animation: props.animation }),
      });
    }
  }
  return table;
}

/** The tile index to show `nowMs` into a looping tile animation. */
export function tileFrameAt(animation: readonly { tile: number; ms: number }[], nowMs: number): number {
  const total = animation.reduce((n, f) => n + f.ms, 0);
  if (total <= 0) return animation[0]?.tile ?? 0;
  let t = Math.max(0, nowMs) % total;
  for (const f of animation) {
    if (t < f.ms) return f.tile;
    t -= f.ms;
  }
  return animation.at(-1)?.tile ?? 0;
}

/**
 * The highest floor to draw. With roof hiding on, every
 * floor above the player is hidden while any of them has a tile on the
 * player's tile (standing indoors). `hasTile` says whether a floor has a
 * tile there on any layer.
 */
export function highestVisibleFloor(
  floors: readonly number[],
  playerFloor: number,
  roofHiding: boolean,
  hasTile: (floor: number) => boolean,
): number {
  const top = Math.max(playerFloor, ...floors);
  if (!roofHiding) return top;
  return floors.some((f) => f > playerFloor && hasTile(f)) ? playerFloor : top;
}

/**
 * The first pixel row (from the top of a frame) that any frame of a sheet
 * draws on: name tags and bars go just above it, so a small figure drawn
 * low in a big frame keeps its tag close. `pixels` is RGBA, `width` wide;
 * frames fill the sheet in rows of `frameWidth` x `frameHeight`. A sheet
 * with nothing drawn gives 0.
 */
export function drawnTop(
  pixels: ArrayLike<number>,
  width: number,
  height: number,
  frameWidth: number,
  frameHeight: number,
): number {
  let top = frameHeight;
  const columns = Math.max(1, Math.floor(width / frameWidth));
  const rows = Math.max(1, Math.floor(height / frameHeight));
  for (let r = 0; r < rows; r++)
    for (let y = 0; y < Math.min(top, frameHeight); y++) {
      const py = r * frameHeight + y;
      let found = false;
      for (let x = 0; x < columns * frameWidth && !found; x++)
        if ((pixels[(py * width + x) * 4 + 3] ?? 0) > 0) found = true;
      if (found) {
        top = Math.min(top, y);
        break;
      }
    }
  return top === frameHeight ? 0 : top;
}
