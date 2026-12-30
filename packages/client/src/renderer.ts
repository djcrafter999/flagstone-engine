import type { ComputedEffects, ViewTransform } from './effects.ts';

/**
 * What the client asks of a renderer. `renderer-pixi` implements it; no
 * other package knows about Pixi. Coordinates are in tiles; fractional
 * values are positions between tiles.
 */

export interface RendererTileset {
  readonly id: string;
  /** Image URL. */
  readonly image: string;
  readonly columns: number;
  readonly count: number;
  readonly margin: number;
  readonly spacing: number;
}

/** A sprite sheet to load: its image and how it is cut into frames. */
export interface RendererSpriteSheet {
  readonly id: string;
  readonly image: string;
  readonly frameWidth: number;
  readonly frameHeight: number;
  /** Point of the frame placed at the bottom centre of the tile, 0..1. */
  readonly anchor: { readonly x: number; readonly y: number };
}

/** How to draw one global tile ID of the current map. */
export interface RendererTileDef {
  readonly tileset: string;
  readonly index: number;
  /** Drawn in the y-sorted pass with entities, whatever its layer's pass. */
  readonly tall: boolean;
  /** Frames as tile indices in the same tileset, each shown for `ms`. */
  readonly animation?: readonly { readonly tile: number; readonly ms: number }[];
}

/** When a map layer is drawn: under the entities, sorted with them by y, or above them. */
export type RenderPass = 'ground' | 'sorted' | 'overhead';

/** One chunk's tiles: per layer in map order, CHUNK_SIZE * CHUNK_SIZE global tile IDs (0 = empty). */
export interface RendererChunk {
  readonly floor: number;
  readonly cx: number;
  readonly cy: number;
  readonly size: number;
  readonly layers: readonly { readonly pass: RenderPass; readonly tiles: readonly number[] }[];
}

/** How one sprite is drawn now. */
export interface SpriteState {
  /** Tile coordinates of the tile the sprite stands on (fractional while moving). */
  readonly x: number;
  readonly y: number;
  readonly floor: number;
  readonly spriteId: string;
  /** Frame index in the sheet, row-major. */
  readonly frame: number;
  /** Name tag drawn above the sprite (world-attached text is drawn in the canvas). */
  readonly label?: string;
  /** Draw the local player's name tag differently. */
  readonly isSelf?: boolean;
  /** Name tag colour (CSS colour); overrides the self/other default. */
  readonly labelColor?: string;
  /** Moves the name tag up (positive) or down, in screen pixels at every zoom. */
  readonly labelOffset?: number;
  /** What the name tag stands on: the drawn figure and its bars (default), or the top edge of the tile. */
  readonly labelFrom?: 'figure' | 'tile';
  /** Small bars above the sprite, top to bottom (health, mana...). `value` is 0..1. */
  readonly bars?: readonly { readonly value: number; readonly color: string }[];
  /** Draws a ring under the sprite in this colour (the selected target). */
  readonly highlight?: string;
}

/** Text that rises from a tile and fades (damage numbers). */
export interface FloatingText {
  readonly x: number;
  readonly y: number;
  readonly floor: number;
  readonly text: string;
  readonly color: string;
  /** How long it shows. */
  readonly ms: number;
}

/** An outlined rectangle of tiles with an optional label (see `Renderer.setMarker`). */
export interface Marker {
  readonly x: number;
  readonly y: number;
  readonly floor: number;
  /** Size in tiles (default 1 x 1). */
  readonly w?: number;
  readonly h?: number;
  readonly color: string;
  /** Fill inside the outline, 0..1 (default 0). */
  readonly fill?: number;
  readonly label?: string;
}

/** How a renderer draws text on the map. Sizes are in screen pixels at every zoom. */
export interface MapText {
  /** Names over characters and items. */
  readonly names: number;
  /** Text that rises and fades (`Renderer.floatText`). */
  readonly floating: number;
  /**
   * What is drawn above the darkness overlay and the screen effects: nothing; `own`: floating text and the tags
   * (name, bars, ring) of the player and of highlighted entities; `all`: every tag.
   */
  readonly aboveDark: 'none' | 'own' | 'all';
}

/** What the client draws with. `renderer-pixi` is the implementation; tests can give their own. */
export interface Renderer {
  /** Creates the canvas inside `container`. */
  init(container: HTMLElement): Promise<void>;
  /** Loads images. Call before drawing. */
  loadAssets(
    tileSize: number,
    tilesets: readonly RendererTileset[],
    sprites: readonly RendererSpriteSheet[],
  ): Promise<void>;
  /**
   * Starts a new map: removes every chunk and sets how global tile IDs
   * draw (`tiles[gid]`, undefined for empty or unknown).
   */
  setMap(tiles: readonly (RendererTileDef | undefined)[]): void;
  /** Adds or replaces a chunk. */
  setChunk(chunk: RendererChunk): void;
  removeChunk(floor: number, cx: number, cy: number): void;
  /**
   * Floors are drawn bottom to top, each with its ground, y-sorted (tiles
   * and sprites) and overhead passes. Floors above `highest` are hidden.
   */
  setVisibleFloors(highest: number): void;
  /** Sets how names and floating text are drawn, before anything is drawn. A renderer without it keeps its own. */
  setMapText?(text: MapText): void;
  /**
   * With true, tile animations stay on their first frame and floating text fades where it stands. Can change at any
   * time. A renderer without it always draws them moving.
   */
  setReducedMotion?(on: boolean): void;
  /** Adds or updates a sprite. Draw order on its floor is by y (bottom edge), then id. */
  setSprite(id: number, state: SpriteState): void;
  removeSprite(id: number): void;
  /** Shows floating text, starting at `nowMs` (the clock `render` gets). */
  floatText(text: FloatingText, nowMs: number): void;
  /**
   * Shades tiles on a floor (an aim preview, an area of effect) under the
   * sprites; a new call with the same `key` replaces that set, an empty
   * list removes it.
   */
  markTiles(
    key: string,
    floor: number,
    tiles: readonly { readonly x: number; readonly y: number }[],
    color: string,
  ): void;
  /**
   * Draws (or with null removes) an outlined tile with a text label, above
   * everything on its floor: the editor's marker for a placed entity, a
   * cursor or a selection.
   */
  setMarker?(key: string, marker: Marker | null): void;
  /** Centres the view on a tile position at an integer zoom (or 1/2, 1/4, 1/8 to zoom out). */
  setCamera(x: number, y: number, zoom: number): void;
  /** The tile under a point in CSS pixels relative to the canvas. */
  screenToTile(px: number, py: number): { x: number; y: number };
  /** Size of the drawing area in CSS pixels. */
  viewSize(): { width: number; height: number };
  /** Zoom and the world pixel at the view's top-left, for the camera set last (effects draw with it). */
  viewTransform(): ViewTransform;
  /**
   * The effects to draw with the next `render`: world items
   * over their floor, the darkness overlay, screen items on top. A renderer
   * without it draws no effects.
   */
  setEffects?(effects: ComputedEffects): void;
  /** Draws a frame; `nowMs` drives tile animations. */
  render(nowMs: number): void;
  readonly canvas: HTMLCanvasElement;
  destroy(): void;
}
