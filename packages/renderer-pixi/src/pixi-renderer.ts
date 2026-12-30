import type {
  ComputedEffects,
  EffectItem,
  FloatingText,
  MapText,
  Marker,
  Renderer,
  RendererChunk,
  RendererSpriteSheet,
  RendererTileDef,
  RendererTileset,
  SpriteState,
  ViewTransform,
} from '@flagstone-engine/client';
import { anchorPixels, drawnTop, falloff, NO_EFFECTS, snapToDevice, tileFrameAt } from '@flagstone-engine/client';
import {
  Application,
  Assets,
  type BLEND_MODES,
  Container,
  Graphics,
  Rectangle,
  RenderTexture,
  Sprite,
  Text,
  Texture,
} from 'pixi.js';

interface Sheet {
  readonly texture: Texture;
  readonly frameWidth: number;
  readonly frameHeight: number;
  readonly columns: number;
  readonly margin: number;
  readonly spacing: number;
  readonly anchor: { readonly x: number; readonly y: number };
  /** First pixel row any frame draws on (sprites; 0 for tilesets): tags and bars go above it. */
  readonly drawnTop: number;
  readonly frames: Map<number, Texture>;
}

interface DrawnSprite {
  readonly root: Container;
  readonly body: Sprite;
  readonly label: Text;
  /** Bars and the highlight ring, redrawn when they change. */
  readonly marks: Graphics;
  marksKey: string;
  spriteId: string;
  frame: number;
  floor: number;
  /** Where the sprite stands in world pixels, unrounded; render() snaps it to device pixels. */
  worldX: number;
  worldY: number;
  /** The tag while it is drawn above the darkness: holds the label, the bars and the front of the ring. */
  above: { readonly root: Container; readonly marks: Graphics } | null;
}

/** One floor's passes: ground tiles, y-sorted tiles and sprites, overhead tiles. */
interface Floating {
  readonly text: Text;
  readonly floor: number;
  /** The tile it started from. */
  readonly tileX: number;
  readonly tileY: number;
  /** Which line above its tile it takes while it stands still. */
  readonly line: number;
  readonly start: number;
  readonly ms: number;
  readonly x: number;
  readonly y: number;
}

interface FloorView {
  readonly root: Container;
  readonly ground: Container;
  readonly sorted: Container;
  readonly overhead: Container;
  /** World effect items of this floor, over its overhead tiles. */
  readonly effects: EffectPass;
}

/**
 * Draws effect items into one container: a Graphics per blend mode for
 * shapes, pooled sprites for sprite frames and soft circles. Rebuilt each
 * frame; nothing is allocated once the pools are big enough.
 */
class EffectPass {
  readonly root = new Container({ sortableChildren: true });
  private readonly shapes: Graphics[] = [];
  private readonly sprites: Sprite[] = [];
  private usedShapes = 0;
  private usedSprites = 0;
  private order = 0;
  /** The shapes drawn last, while nothing else was drawn over them. */
  private open: Graphics | undefined;

  begin(): void {
    this.usedShapes = 0;
    this.usedSprites = 0;
    this.order = 0;
    this.open = undefined;
  }

  end(): void {
    for (const g of this.shapes.slice(this.usedShapes)) {
      if (g.visible) g.clear();
      g.visible = false;
    }
    for (const s of this.sprites.slice(this.usedSprites)) s.visible = false;
  }

  /** Where to draw the next shape: over everything drawn so far. Shapes in a row share one object. */
  shape(blend: BLEND_MODES): Graphics {
    if (this.open?.blendMode === blend) return this.open;
    let g = this.shapes[this.usedShapes];
    if (g === undefined) {
      g = new Graphics();
      this.shapes.push(g);
      this.root.addChild(g);
    }
    this.usedShapes++;
    g.clear();
    g.blendMode = blend;
    g.visible = true;
    g.zIndex = this.order++;
    this.open = g;
    return g;
  }

  /** The next sprite, over everything drawn so far. */
  sprite(texture: Texture): Sprite {
    let s = this.sprites[this.usedSprites];
    if (s === undefined) {
      s = new Sprite(texture);
      this.sprites.push(s);
      this.root.addChild(s);
    }
    this.usedSprites++;
    s.texture = texture;
    s.visible = true;
    s.zIndex = this.order++;
    this.open = undefined;
    return s;
  }

  destroy(): void {
    this.root.destroy({ children: true });
  }
}

/** What a chunk added to the stage, so it can be taken away again. */
interface DrawnChunk {
  readonly size: number;
  /** The cells that have a tile, by index in the chunk. */
  readonly filled: ReadonlySet<number>;
  readonly ground: Container;
  readonly overhead: Container;
  readonly sorted: Sprite[];
  readonly animated: { readonly sprite: Sprite; readonly def: RendererTileDef }[];
}

/** Sprites in the sorted pass order by bottom edge; tiles of a row go behind sprites on that row. */
const ROW = 10_000_000;
const SPRITE_OFFSET = 1_000;
/** Straight pieces in the front half of a target ring. */
const RING_STEPS = 16;

/** Cuts frame `index` (row-major) out of a sheet, caching the texture. */
function frameTexture(sheet: Sheet, index: number): Texture {
  let texture = sheet.frames.get(index);
  if (texture === undefined) {
    const x = sheet.margin + (index % sheet.columns) * (sheet.frameWidth + sheet.spacing);
    const y = sheet.margin + Math.floor(index / sheet.columns) * (sheet.frameHeight + sheet.spacing);
    texture = new Texture({
      source: sheet.texture.source,
      frame: new Rectangle(x, y, sheet.frameWidth, sheet.frameHeight),
    });
    sheet.frames.set(index, texture);
  }
  return texture;
}

const chunkKey = (floor: number, cx: number, cy: number): string => `${floor}/${cx}/${cy}`;

/**
 * PixiJS implementation of the Renderer interface. Pixel art is scaled by
 * integer zoom with nearest-neighbour sampling. Floors stack bottom to top;
 * on each floor, ground layers draw first, then tiles of sorted layers,
 * tall tiles and sprites ordered by their bottom edge, then overhead
 * layers. Sprites are placed by their sheet's anchor at the bottom centre
 * of their tile.
 */
export class PixiRenderer implements Renderer {
  private readonly app = new Application();
  private readonly world = new Container();
  private readonly floorsRoot = new Container({ sortableChildren: true });
  private readonly floors = new Map<number, FloorView>();
  private readonly sheets = new Map<string, Sheet>();
  private readonly sprites = new Map<number, DrawnSprite>();
  private readonly chunks = new Map<string, DrawnChunk>();
  private readonly floating: Floating[] = [];
  private mapText: MapText = { names: 10, floating: 11, aboveDark: 'none' };
  private reducedMotion = false;
  private readonly marks = new Map<string, Graphics>();
  private readonly markers = new Map<string, Container>();
  private tiles: readonly (RendererTileDef | undefined)[] = [];
  private highestFloor = Number.POSITIVE_INFINITY;
  private tileSize = 16;
  private zoom = 1;
  private camera = { x: 0, y: 0 };
  private effects: ComputedEffects = NO_EFFECTS;
  private readonly screenEffects = new EffectPass();
  /** Tags and floating text above the darkness and the screen effects; placed like the world. */
  private readonly aboveDark = new Container({ sortableChildren: true });
  private chunkSize = 0;
  /** The darkness overlay: lights drawn into a texture at half size, multiplied over the world. */
  private readonly lightScene = new Container();
  private readonly lightAmbient = new Graphics();
  private readonly lightPool: Sprite[] = [];
  private lightTexture: RenderTexture | null = null;
  private readonly lightSprite = new Sprite();
  private glow: Texture | null = null;

  get canvas(): HTMLCanvasElement {
    return this.app.canvas;
  }

  async init(container: HTMLElement): Promise<void> {
    await this.app.init({
      resizeTo: container,
      background: '#101018',
      antialias: false,
      autoDensity: true,
      resolution: window.devicePixelRatio || 1,
    });
    this.app.ticker.stop();
    this.world.addChild(this.floorsRoot);
    this.lightSprite.blendMode = 'multiply';
    this.lightSprite.visible = false;
    this.lightScene.addChild(this.lightAmbient);
    this.app.stage.addChild(this.world, this.lightSprite, this.screenEffects.root, this.aboveDark);
    container.prepend(this.app.canvas);
    container.dataset.renderer = this.describe();
  }

  /** Which Pixi renderer runs, and on what (`webgl: ANGLE (...)`), for tests and bug reports. */
  describe(): string {
    const renderer: { readonly name: string; readonly gl?: WebGLRenderingContext | WebGL2RenderingContext } =
      this.app.renderer;
    const gl = renderer.gl;
    if (gl === undefined) return renderer.name;
    const info = gl.getExtension('WEBGL_debug_renderer_info');
    const device: unknown = gl.getParameter(info === null ? gl.RENDERER : info.UNMASKED_RENDERER_WEBGL);
    return `${renderer.name}: ${String(device)}`;
  }

  async loadAssets(
    tileSize: number,
    tilesets: readonly RendererTileset[],
    sprites: readonly RendererSpriteSheet[],
  ): Promise<void> {
    this.tileSize = tileSize;
    const load = async (
      id: string,
      image: string,
      frame: { width: number; height: number; columns?: number; margin?: number; spacing?: number },
      anchor: { x: number; y: number },
      sprite = false,
    ): Promise<void> => {
      const texture: Texture = await Assets.load(image);
      texture.source.scaleMode = 'nearest';
      let top = 0;
      if (sprite) {
        const { pixels, width, height } = this.app.renderer.extract.pixels(texture);
        top = drawnTop(pixels, width, height, frame.width, frame.height);
      }
      this.sheets.set(id, {
        texture,
        frameWidth: frame.width,
        frameHeight: frame.height,
        columns: frame.columns ?? Math.max(1, Math.floor(texture.width / frame.width)),
        margin: frame.margin ?? 0,
        spacing: frame.spacing ?? 0,
        anchor,
        drawnTop: top,
        frames: new Map(),
      });
    };
    await Promise.all([
      ...tilesets.map((t) =>
        load(
          t.id,
          t.image,
          { width: tileSize, height: tileSize, columns: t.columns, margin: t.margin, spacing: t.spacing },
          { x: 0, y: 0 },
        ),
      ),
      ...sprites.map((s) => load(s.id, s.image, { width: s.frameWidth, height: s.frameHeight }, s.anchor, true)),
    ]);
  }

  setMap(tiles: readonly (RendererTileDef | undefined)[]): void {
    for (const key of [...this.chunks.keys()]) {
      const [f = 0, cx = 0, cy = 0] = key.split('/').map(Number);
      this.removeChunk(f, cx, cy);
    }
    this.tiles = tiles;
  }

  private floor(floor: number): FloorView {
    let view = this.floors.get(floor);
    if (view === undefined) {
      const root = new Container();
      const ground = new Container();
      const sorted = new Container({ sortableChildren: true });
      const overhead = new Container();
      const effects = new EffectPass();
      root.addChild(ground, sorted, overhead, effects.root);
      root.zIndex = floor;
      root.visible = floor <= this.highestFloor;
      this.floorsRoot.addChild(root);
      view = { root, ground, sorted, overhead, effects };
      this.floors.set(floor, view);
    }
    return view;
  }

  setChunk(chunk: RendererChunk): void {
    this.removeChunk(chunk.floor, chunk.cx, chunk.cy);
    const view = this.floor(chunk.floor);
    const ts = this.tileSize;
    const filled = new Set<number>();
    const drawn: DrawnChunk = {
      size: chunk.size,
      filled,
      ground: new Container(),
      overhead: new Container(),
      sorted: [],
      animated: [],
    };
    this.chunkSize = chunk.size;
    chunk.layers.forEach((layer, layerIndex) => {
      for (let i = 0; i < layer.tiles.length; i++) {
        const def = this.tiles[layer.tiles[i] ?? 0];
        const sheet = def === undefined ? undefined : this.sheets.get(def.tileset);
        if (def === undefined || sheet === undefined) continue;
        filled.add(i);
        const x = chunk.cx * chunk.size + (i % chunk.size);
        const y = chunk.cy * chunk.size + Math.floor(i / chunk.size);
        const sprite = new Sprite(frameTexture(sheet, def.index));
        sprite.position.set(x * ts, y * ts);
        if (def.animation !== undefined) drawn.animated.push({ sprite, def });
        if (layer.pass === 'sorted' || def.tall) {
          sprite.zIndex = (y + 1) * ROW + layerIndex;
          view.sorted.addChild(sprite);
          drawn.sorted.push(sprite);
        } else if (layer.pass === 'overhead') drawn.overhead.addChild(sprite);
        else drawn.ground.addChild(sprite);
      }
    });
    view.ground.addChild(drawn.ground);
    view.overhead.addChild(drawn.overhead);
    this.chunks.set(chunkKey(chunk.floor, chunk.cx, chunk.cy), drawn);
  }

  removeChunk(floor: number, cx: number, cy: number): void {
    const key = chunkKey(floor, cx, cy);
    const drawn = this.chunks.get(key);
    if (drawn === undefined) return;
    drawn.ground.destroy({ children: true });
    drawn.overhead.destroy({ children: true });
    for (const s of drawn.sorted) s.destroy();
    this.chunks.delete(key);
  }

  /** Whether a floor that is drawn above this tile's has a tile there, such as the roof of a house. */
  private covered(x: number, y: number, floor: number): boolean {
    const size = this.chunkSize;
    if (size === 0) return false;
    const tx = Math.round(x);
    const ty = Math.round(y);
    const cx = Math.floor(tx / size);
    const cy = Math.floor(ty / size);
    for (const f of this.floors.keys()) {
      if (f <= floor || f > this.highestFloor) continue;
      if (this.chunks.get(chunkKey(f, cx, cy))?.filled.has((ty - cy * size) * size + (tx - cx * size)) === true)
        return true;
    }
    return false;
  }

  /** Moves a sprite's tag above the darkness, or back into the world. */
  private lift(drawn: DrawnSprite, up: boolean): void {
    if (up === (drawn.above !== null)) return;
    if (drawn.above === null) {
      const root = new Container();
      const marks = new Graphics();
      root.addChild(marks, drawn.label);
      this.aboveDark.addChild(root);
      drawn.above = { root, marks };
    } else {
      drawn.root.addChild(drawn.label);
      drawn.above.root.destroy({ children: true });
      drawn.above = null;
    }
  }

  setVisibleFloors(highest: number): void {
    this.highestFloor = highest;
    for (const [floor, view] of this.floors) view.root.visible = floor <= highest;
  }

  setReducedMotion(on: boolean): void {
    this.reducedMotion = on;
  }

  setMapText(text: MapText): void {
    this.mapText = text;
    for (const drawn of this.sprites.values()) drawn.label.style.fontSize = text.names;
  }

  setSprite(id: number, state: SpriteState): void {
    const sheet = this.sheets.get(state.spriteId);
    if (sheet === undefined) return;
    let drawn = this.sprites.get(id);
    if (drawn === undefined) {
      const root = new Container();
      const body = new Sprite(frameTexture(sheet, state.frame));
      const label = new Text({
        text: '',
        style: {
          fontFamily: 'monospace',
          fontSize: this.mapText.names,
          fill: '#ffffff',
          stroke: { color: '#000000', width: 3 },
        },
        resolution: 4,
      });
      label.anchor.set(0.5, 1);
      const marks = new Graphics();
      root.addChild(marks, body, label);
      this.floor(state.floor).sorted.addChild(root);
      drawn = {
        root,
        body,
        label,
        marks,
        marksKey: '',
        spriteId: state.spriteId,
        frame: state.frame,
        floor: state.floor,
        worldX: 0,
        worldY: 0,
        above: null,
      };
      this.sprites.set(id, drawn);
    }
    if (drawn.floor !== state.floor) {
      this.floor(state.floor).sorted.addChild(drawn.root);
      drawn.floor = state.floor;
    }
    if (drawn.spriteId !== state.spriteId || drawn.frame !== state.frame) {
      drawn.body.texture = frameTexture(sheet, state.frame);
      drawn.spriteId = state.spriteId;
      drawn.frame = state.frame;
    }
    // The anchor in whole art pixels, so the frame's texels stay on the pixel grid.
    drawn.body.position.set(
      -anchorPixels(sheet.frameWidth, sheet.anchor.x),
      -anchorPixels(sheet.frameHeight, sheet.anchor.y),
    );
    const ts = this.tileSize;
    drawn.worldX = (state.x + 0.5) * ts;
    drawn.worldY = (state.y + 1) * ts;
    const tags = this.mapText.aboveDark;
    this.lift(
      drawn,
      (tags === 'all' || (tags === 'own' && (state.isSelf === true || state.highlight !== undefined))) &&
        !this.covered(state.x, state.y, state.floor),
    );
    this.placeSprite(drawn);
    drawn.root.zIndex = (state.y + 1) * ROW + SPRITE_OFFSET + id;
    if (drawn.above !== null) drawn.above.root.zIndex = drawn.root.zIndex;
    const text = state.label ?? '';
    if (drawn.label.text !== text) drawn.label.text = text;
    drawn.label.visible = text !== '';
    drawn.label.style.fill = state.labelColor ?? (state.isSelf === true ? '#ffe680' : '#ffffff');
    const bars = state.bars ?? [];
    // Tags and bars sit just above the drawn figure and keep their size on
    // screen whatever the tile size and zoom (bars: 4 px tall, 6 px apart).
    const zoom = Math.max(1, this.zoom);
    const top = -(sheet.frameHeight * sheet.anchor.y - sheet.drawnTop) - 2 / zoom;
    const step = 6 / zoom;
    const base = state.labelFrom === 'tile' ? -ts - 2 / zoom : top - bars.length * step;
    drawn.label.position.set(0, base - (state.labelOffset ?? 0) / zoom);
    drawn.label.scale.set(1 / zoom);
    const marksKey = `${drawn.above === null ? '' : 'above|'}${zoom}|${state.highlight ?? ''}|${bars.map((b) => `${b.color}:${b.value.toFixed(3)}`).join(',')}`;
    if (marksKey !== drawn.marksKey) {
      drawn.marksKey = marksKey;
      const g = drawn.marks;
      g.clear();
      if (state.highlight !== undefined)
        g.ellipse(0, -2 / zoom, ts * 0.45, ts * 0.18).stroke({ color: state.highlight, width: 3 / zoom });
      const tag = drawn.above?.marks ?? g;
      if (drawn.above !== null) {
        tag.clear();
        // The front half only: the back of the ring stays behind the figure.
        if (state.highlight !== undefined) {
          tag.moveTo(ts * 0.45, -2 / zoom);
          for (let i = 1; i <= RING_STEPS; i++) {
            const a = (i / RING_STEPS) * Math.PI;
            tag.lineTo(Math.cos(a) * ts * 0.45, -2 / zoom + Math.sin(a) * ts * 0.18);
          }
          tag.stroke({ color: state.highlight, width: 3 / zoom });
        }
      }
      // About a tile wide, at least 20 px on screen.
      const w = Math.max(20 / zoom, ts * 0.8);
      const h = 4 / zoom;
      bars.forEach((bar, i) => {
        const y = top - (bars.length - i) * step;
        tag.rect(-w / 2, y, w, h).fill({ color: '#000000', alpha: 0.6 });
        tag.rect(-w / 2, y, w * Math.min(1, Math.max(0, bar.value)), h).fill(bar.color);
      });
    }
  }

  floatText(t: FloatingText, nowMs: number): void {
    const text = new Text({
      text: t.text,
      style: {
        fontFamily: 'monospace',
        fontSize: this.mapText.floating,
        fill: t.color,
        align: 'center',
        stroke: { color: '#000000', width: 3 },
      },
      resolution: 4,
    });
    text.anchor.set(0.5, 1);
    text.zIndex = Number.MAX_SAFE_INTEGER;
    const ts = this.tileSize;
    const x = (t.x + 0.5) * ts;
    const y = t.y * ts;
    text.position.set(x, y);
    // Texts that don't rise away would cover each other: each takes the lowest free line over its tile.
    const taken = new Set(
      this.floating.filter((f) => f.x === x && f.y === y && f.floor === t.floor).map((f) => f.line),
    );
    let line = 0;
    while (taken.has(line)) line++;
    this.floating.push({ line, text, floor: t.floor, tileX: t.x, tileY: t.y, start: nowMs, ms: t.ms, x, y });
  }

  markTiles(
    key: string,
    floor: number,
    tiles: readonly { readonly x: number; readonly y: number }[],
    color: string,
  ): void {
    this.marks.get(key)?.destroy();
    this.marks.delete(key);
    if (tiles.length === 0) return;
    const g = new Graphics();
    const ts = this.tileSize;
    for (const t of tiles) g.rect(t.x * ts, t.y * ts, ts, ts).fill({ color, alpha: 0.35 });
    // Above the ground layers, under every sprite and tall tile of the floor.
    g.zIndex = Number.MIN_SAFE_INTEGER;
    this.floor(floor).sorted.addChild(g);
    this.marks.set(key, g);
  }

  setMarker(key: string, marker: Marker | null): void {
    const old = this.markers.get(key);
    if (old !== undefined) {
      old.destroy({ children: true });
      this.markers.delete(key);
    }
    if (marker === null) return;
    const ts = this.tileSize;
    const root = new Container();
    const g = new Graphics();
    const w = (marker.w ?? 1) * ts;
    const h = (marker.h ?? 1) * ts;
    if ((marker.fill ?? 0) > 0) g.rect(0, 0, w, h).fill({ color: marker.color, alpha: marker.fill ?? 0 });
    g.rect(0, 0, w, h).stroke({ color: marker.color, width: 1, alignment: 1 });
    root.addChild(g);
    if (marker.label !== undefined && marker.label !== '') {
      const text = new Text({
        text: marker.label,
        style: { fontFamily: 'monospace', fontSize: 10, fill: marker.color, stroke: { color: '#000000', width: 3 } },
        resolution: 4,
      });
      text.anchor.set(0.5, 1);
      text.position.set(w / 2, -1);
      text.label = 'label';
      root.addChild(text);
    }
    root.position.set(marker.x * ts, marker.y * ts);
    root.zIndex = Number.MAX_SAFE_INTEGER - 1;
    this.floor(marker.floor).overhead.addChild(root);
    this.markers.set(key, root);
  }

  removeSprite(id: number): void {
    const drawn = this.sprites.get(id);
    if (drawn === undefined) return;
    drawn.above?.root.destroy({ children: true });
    drawn.root.destroy({ children: true });
    this.sprites.delete(id);
  }

  setCamera(x: number, y: number, zoom: number): void {
    this.camera = { x, y };
    this.zoom = zoom >= 1 ? Math.floor(zoom) : 2 ** Math.max(-3, Math.round(Math.log2(Math.max(zoom, 0.125))));
  }

  viewSize(): { width: number; height: number } {
    return { width: this.app.screen.width, height: this.app.screen.height };
  }

  /** Where the world container goes for the current camera, in CSS pixels. */
  private worldPosition(): { x: number; y: number } {
    const { width, height } = this.viewSize();
    const ts = this.tileSize;
    const scale = this.deviceScale();
    // The camera centre in device pixels, rounded the same way as sprites,
    // so the player stays on one device pixel while walking.
    return {
      x: snapToDevice(width / 2, scale / this.zoom) - snapToDevice((this.camera.x + 0.5) * ts, scale) * this.zoom,
      y: snapToDevice(height / 2, scale / this.zoom) - snapToDevice((this.camera.y + 0.5) * ts, scale) * this.zoom,
    };
  }

  viewTransform(): ViewTransform {
    const { width, height } = this.viewSize();
    const p = this.worldPosition();
    return { zoom: this.zoom, originX: -p.x / this.zoom, originY: -p.y / this.zoom, width, height };
  }

  setEffects(effects: ComputedEffects): void {
    this.effects = effects;
  }

  /** A white disc fading out by `falloff`, for lights and soft circles. */
  private glowTexture(): Texture {
    if (this.glow !== null) return this.glow;
    const size = 128;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const g = canvas.getContext('2d');
    if (g !== null) {
      const img = g.createImageData(size, size);
      for (let y = 0; y < size; y++)
        for (let x = 0; x < size; x++) {
          const t = Math.hypot(x + 0.5 - size / 2, y + 0.5 - size / 2) / (size / 2);
          const i = (y * size + x) * 4;
          img.data[i] = 255;
          img.data[i + 1] = 255;
          img.data[i + 2] = 255;
          img.data[i + 3] = Math.round(falloff(t) * 255);
        }
      g.putImageData(img, 0, 0);
    }
    this.glow = Texture.from(canvas);
    return this.glow;
  }

  /** Draws items into a pass; `unit` turns the slot's units into the pass's pixels (tile size or 1). */
  private drawItems(pass: EffectPass, items: readonly EffectItem[], unit: number, spriteScale: number): void {
    pass.begin();
    for (const item of items) {
      const alpha = item.alpha ?? 1;
      const blend = item.blend ?? 'normal';
      switch (item.kind) {
        case 'rect':
          pass
            .shape(blend)
            .rect(item.x * unit, item.y * unit, item.w * unit, item.h * unit)
            .fill({ color: item.color, alpha });
          break;
        case 'circle':
          if (item.soft === true) {
            const s = pass.sprite(this.glowTexture());
            const d = item.r * 2 * unit;
            s.anchor.set(0.5);
            s.position.set(item.x * unit, item.y * unit);
            s.width = d;
            s.height = d;
            s.tint = item.color;
            s.alpha = alpha;
            s.blendMode = blend;
          } else
            pass
              .shape(blend)
              .circle(item.x * unit, item.y * unit, item.r * unit)
              .fill({ color: item.color, alpha });
          break;
        case 'line':
          pass
            .shape(blend)
            .moveTo(item.x1 * unit, item.y1 * unit)
            .lineTo(item.x2 * unit, item.y2 * unit)
            .stroke({ color: item.color, alpha, width: item.width * unit });
          break;
        case 'sprite': {
          const sheet = this.sheets.get(item.sprite);
          if (sheet === undefined) break;
          const s = pass.sprite(frameTexture(sheet, item.frame));
          s.anchor.set(0.5);
          s.position.set(item.x * unit, item.y * unit);
          s.scale.set((item.scale ?? 1) * spriteScale);
          s.tint = item.tint ?? 0xffffff;
          s.alpha = alpha;
          s.blendMode = blend;
          break;
        }
      }
    }
    pass.end();
  }

  /** Renders the darkness overlay for this frame into its texture (half size: light is soft). */
  private drawLight(): void {
    const light = this.effects.light;
    this.lightSprite.visible = light !== null;
    if (light === null) return;
    const { width, height } = this.viewSize();
    const w = Math.max(1, Math.ceil(width / 2));
    const h = Math.max(1, Math.ceil(height / 2));
    if (this.lightTexture === null || this.lightTexture.width !== w || this.lightTexture.height !== h) {
      this.lightTexture?.destroy(true);
      this.lightTexture = RenderTexture.create({ width: w, height: h, resolution: 1 });
      this.lightSprite.texture = this.lightTexture;
    }
    this.lightSprite.width = width;
    this.lightSprite.height = height;
    this.lightAmbient.clear().rect(0, 0, w, h).fill(light.ambient);
    const t = this.viewTransform();
    const k = (this.tileSize * t.zoom) / 2;
    let used = 0;
    for (const l of light.lights) {
      let s = this.lightPool[used];
      if (s === undefined) {
        s = new Sprite(this.glowTexture());
        s.anchor.set(0.5);
        s.blendMode = 'add';
        this.lightPool.push(s);
        this.lightScene.addChild(s);
      }
      used++;
      s.visible = true;
      s.position.set(l.x * k - (t.originX * t.zoom) / 2, l.y * k - (t.originY * t.zoom) / 2);
      s.width = l.radius * 2 * k;
      s.height = l.radius * 2 * k;
      s.tint = l.color;
      s.alpha = Math.min(1, l.intensity);
    }
    for (let i = used; i < this.lightPool.length; i++) {
      const s = this.lightPool[i];
      if (s !== undefined) s.visible = false;
    }
    this.app.renderer.render({ container: this.lightScene, target: this.lightTexture, clear: true });
  }

  screenToTile(px: number, py: number): { x: number; y: number } {
    const scale = this.zoom;
    return {
      x: Math.floor((px - this.world.position.x) / (this.tileSize * scale)),
      y: Math.floor((py - this.world.position.y) / (this.tileSize * scale)),
    };
  }

  /** Device pixels per world pixel: the zoom times the canvas resolution. */
  private deviceScale(): number {
    return this.zoom * this.app.renderer.resolution;
  }

  /**
   * Puts a sprite on the device-pixel grid. The camera snaps to the same
   * grid, so a moving sprite (above all the followed player) glides with
   * the map instead of jumping a whole art pixel at high zoom.
   */
  private placeSprite(drawn: DrawnSprite): void {
    const scale = this.deviceScale();
    drawn.root.position.set(snapToDevice(drawn.worldX, scale), snapToDevice(drawn.worldY, scale));
    drawn.above?.root.position.copyFrom(drawn.root.position);
  }

  render(nowMs: number): void {
    this.world.scale.set(this.zoom);
    const p = this.worldPosition();
    this.world.position.set(p.x, p.y);
    this.aboveDark.scale.set(this.zoom);
    this.aboveDark.position.set(p.x, p.y);
    const byFloor = new Map<number, EffectItem[]>();
    for (const item of this.effects.world) {
      const f = item.floor ?? this.effects.floor;
      const list = byFloor.get(f);
      if (list === undefined) byFloor.set(f, [item]);
      else list.push(item);
    }
    for (const [floor, view] of this.floors) this.drawItems(view.effects, byFloor.get(floor) ?? [], this.tileSize, 1);
    for (const [floor, items] of byFloor)
      if (!this.floors.has(floor)) this.drawItems(this.floor(floor).effects, items, this.tileSize, 1);
    this.drawLight();
    this.drawItems(this.screenEffects, this.effects.screen, 1, this.zoom);
    for (const marker of this.markers.values()) {
      const label = marker.getChildByLabel('label');
      if (label !== null) label.scale.set(1 / this.zoom);
    }
    for (const drawn of this.sprites.values()) {
      drawn.label.scale.set(1 / this.zoom);
      this.placeSprite(drawn);
      if (drawn.above !== null) drawn.above.root.visible = drawn.floor <= this.highestFloor;
    }
    for (let i = this.floating.length - 1; i >= 0; i--) {
      const f = this.floating[i];
      if (f === undefined) continue;
      const t = (nowMs - f.start) / f.ms;
      if (t >= 1) {
        f.text.destroy();
        this.floating.splice(i, 1);
        continue;
      }
      const up = this.mapText.aboveDark !== 'none' && !this.covered(f.tileX, f.tileY, f.floor);
      const layer = up ? this.aboveDark : this.floor(f.floor).sorted;
      if (f.text.parent !== layer) layer.addChild(f.text);
      f.text.visible = f.floor <= this.highestFloor;
      // Standing still, it starts above the name of who stands there.
      const { names, floating } = this.mapText;
      const rise = this.reducedMotion
        ? Math.max(this.tileSize / 2, (names + 6) / this.zoom) + (f.line * (floating + 4)) / this.zoom
        : t * this.tileSize;
      f.text.position.set(f.x, f.y - rise);
      f.text.alpha = 1 - t * t;
      f.text.scale.set(1 / this.zoom);
    }
    for (const chunk of this.chunks.values())
      for (const { sprite, def } of chunk.animated) {
        const sheet = this.sheets.get(def.tileset);
        if (sheet !== undefined && def.animation !== undefined)
          sprite.texture = frameTexture(sheet, tileFrameAt(def.animation, this.reducedMotion ? 0 : nowMs));
      }
    this.app.render();
  }

  destroy(): void {
    this.app.destroy(true, { children: true });
  }
}
