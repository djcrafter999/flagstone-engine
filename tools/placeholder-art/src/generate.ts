import { type ExtraArt, generateExtraArt } from './extras.ts';
import { GLYPH_HEIGHT, textWidth } from './font.ts';
import { inkFor, type Rgba, RgbaImage, shade } from './image.ts';

/** Smallest and largest supported tile sizes, in pixels. */
export const MIN_TILE_SIZE = 4;
export const MAX_TILE_SIZE = 256;
/** Below this tile size, tiles and frames carry colour only; labels would not be readable. */
export const LABEL_MIN_TILE_SIZE = 16;

/** One placeholder tile. Flags mirror the tileset properties in docs/03-content-and-maps.md. */
export interface PlaceholderTile {
  readonly name: string;
  /** Two-letter label drawn on the tile. */
  readonly code: string;
  readonly color: Rgba;
  readonly blocksMove: boolean;
  readonly blocksSight: boolean;
  readonly tall: boolean;
}

const tile = (name: string, code: string, color: Rgba, flags: Partial<PlaceholderTile> = {}): PlaceholderTile => ({
  name,
  code,
  color,
  blocksMove: false,
  blocksSight: false,
  tall: false,
  ...flags,
});

/** The placeholder tileset, in index order. */
export const PLACEHOLDER_TILES: readonly PlaceholderTile[] = [
  tile('grass', 'GR', [88, 160, 72, 255]),
  tile('dirt', 'DI', [150, 112, 72, 255]),
  tile('sand', 'SA', [222, 204, 140, 255]),
  tile('floor', 'FL', [176, 176, 168, 255]),
  tile('wall', 'WA', [84, 84, 96, 255], { blocksMove: true, blocksSight: true }),
  tile('water', 'WT', [64, 112, 200, 255], { blocksMove: true }),
  tile('tree', 'TR', [36, 96, 48, 255], { blocksMove: true, blocksSight: true, tall: true }),
  tile('door', 'DO', [128, 80, 40, 255]),
  tile('stairs_up', 'UP', [200, 168, 96, 255]),
  tile('stairs_down', 'DN', [120, 100, 64, 255]),
  tile('portal', 'PO', [148, 72, 196, 255]),
  tile('roof', 'RF', [168, 64, 56, 255], { blocksMove: true }),
];

/** Tiles per row in the tileset image. */
export const TILESET_COLUMNS = 4;

/** Character sheet rows, top to bottom. */
export const DIRECTIONS = ['south', 'west', 'east', 'north'] as const;
/** Character sheet columns: frame 0 is idle, frames 1-2 are the walk cycle. */
export const ANIMATIONS = { idle: [0], walk: [1, 2] } as const;
const FRAMES_PER_ROW = 3;

/** The `.tileset.json` content for the placeholder tileset (docs/03-content-and-maps.md). */
export interface PlaceholderTilesetFile {
  readonly image: string;
  readonly columns: number;
  readonly count: number;
  /** Only tiles with a flag set, as the content format leaves defaults out. */
  readonly tiles: Readonly<Record<string, { blocksMove?: true; blocksSight?: true; tall?: true }>>;
}

/** The `.sprite.json` content for the placeholder character: idle and walk, plain and per direction. */
export interface PlaceholderSpriteFile {
  readonly image: string;
  readonly frameWidth: number;
  readonly frameHeight: number;
  readonly animations: Readonly<Record<string, { readonly frames: readonly number[]; readonly ms: number }>>;
}

/** File names the generator writes. */
export const PLACEHOLDER_FILES = {
  tilesetImage: 'placeholder-tileset.png',
  tileset: 'placeholder.tileset.json',
  characterImage: 'placeholder-character.png',
  sprite: 'character.sprite.json',
} as const;

/** Frame times: idle barely changes, walking cycles fast. */
const ANIMATION_MS = { idle: 1000, walk: 150 } as const;

/** The generated art, ready to encode: tiles, the character, creatures and item icons. */
export interface PlaceholderArt extends ExtraArt {
  readonly tileset: RgbaImage;
  readonly character: RgbaImage;
  readonly tilesetFile: PlaceholderTilesetFile;
  readonly spriteFile: PlaceholderSpriteFile;
}

/** A tile size the generator cannot use, with a suggested fix. */
export class TileSizeError extends Error {
  readonly code = 'TWA001';
  readonly fix: string;

  constructor(value: unknown) {
    super(`Tile size must be a whole number from ${MIN_TILE_SIZE} to ${MAX_TILE_SIZE}; got ${String(value)}.`);
    this.name = 'TileSizeError';
    this.fix = `Pass --tile-size with a value such as 16 or 32.`;
  }
}

function assertTileSize(tileSize: number): void {
  if (!Number.isInteger(tileSize) || tileSize < MIN_TILE_SIZE || tileSize > MAX_TILE_SIZE) {
    throw new TileSizeError(tileSize);
  }
}

/** Integer font scale for a tile size: 1 at 16 px, 2 at 32 px, and so on. */
function fontScale(tileSize: number): number {
  return Math.max(1, Math.floor(tileSize / LABEL_MIN_TILE_SIZE));
}

function drawTile(image: RgbaImage, index: number, def: PlaceholderTile, size: number): void {
  const x0 = (index % TILESET_COLUMNS) * size;
  const y0 = Math.floor(index / TILESET_COLUMNS) * size;
  image.fillRect(x0, y0, size, size, def.color);
  // Edge shading makes the grid visible when tiles repeat.
  image.fillRect(x0, y0 + size - 1, size, 1, shade(def.color, -40));
  image.fillRect(x0 + size - 1, y0, 1, size, shade(def.color, -40));
  image.fillRect(x0, y0, size - 1, 1, shade(def.color, 30));
  image.fillRect(x0, y0, 1, size - 1, shade(def.color, 30));
  if (def.blocksMove && size >= 8) {
    // A contrasting inner border marks tiles that block movement.
    image.strokeRect(x0 + 2, y0 + 2, size - 4, size - 4, shade(def.color, -60));
  }
  if (size < LABEL_MIN_TILE_SIZE) return;
  const scale = fontScale(size);
  const ink = inkFor(def.color);
  const pad = 2 * scale;
  image.drawText(String(index), x0 + pad, y0 + pad, ink, scale);
  const codeWidth = textWidth(def.code) * scale;
  image.drawText(def.code, x0 + size - pad - codeWidth - 1, y0 + size - pad - GLYPH_HEIGHT * scale - 1, ink, scale);
}

const SKIN: Rgba = [240, 200, 160, 255];
const TUNIC: Rgba = [56, 120, 200, 255];
const LEGS: Rgba = [60, 52, 72, 255];
const EYE: Rgba = [20, 20, 28, 255];

function drawFrame(
  image: RgbaImage,
  row: number,
  column: number,
  direction: (typeof DIRECTIONS)[number],
  size: number,
): void {
  const x0 = column * size;
  const y0 = row * size;
  const unit = Math.max(1, Math.floor(size / 16));
  const bodyW = Math.max(2, Math.round(size * 0.5));
  const bodyX = x0 + Math.floor((size - bodyW) / 2);
  const legH = Math.max(1, Math.round(size * 0.19));
  const bodyH = Math.max(2, Math.round(size * 0.38));
  const headH = Math.max(2, Math.round(size * 0.31));
  const headW = Math.max(2, Math.round(bodyW * 0.8));
  const headX = x0 + Math.floor((size - headW) / 2);
  // Walk frames lift one leg; the body bobs up on frame 1.
  const bob = column === 1 ? unit : 0;
  const legBottom = y0 + size;
  const legW = Math.max(1, Math.floor(bodyW / 2) - unit);
  const leftLift = column === 1 ? unit * 2 : 0;
  const rightLift = column === 2 ? unit * 2 : 0;
  image.fillRect(bodyX, legBottom - legH - bob, legW, legH - leftLift + bob, LEGS);
  image.fillRect(bodyX + bodyW - legW, legBottom - legH - bob, legW, legH - rightLift + bob, LEGS);
  const bodyY = legBottom - legH - bodyH - bob;
  image.fillRect(bodyX, bodyY, bodyW, bodyH, TUNIC);
  const headY = bodyY - headH;
  image.fillRect(headX, headY, headW, headH, SKIN);
  // Eyes show facing: both for south, one on the facing side for west/east, none for north.
  const eye = unit;
  const eyeY = headY + Math.floor(headH / 2);
  if (direction === 'south' || direction === 'west') image.fillRect(headX + eye, eyeY, eye, eye, EYE);
  if (direction === 'south' || direction === 'east') image.fillRect(headX + headW - 2 * eye, eyeY, eye, eye, EYE);
  if (size >= LABEL_MIN_TILE_SIZE) {
    const scale = fontScale(size);
    const letter = direction.charAt(0).toUpperCase();
    const ink = inkFor(TUNIC);
    image.drawText(
      letter,
      bodyX + Math.floor((bodyW - 3 * scale) / 2),
      bodyY + Math.floor((bodyH - 5 * scale) / 2),
      ink,
      scale,
    );
  }
}

/** Generates the placeholder tileset and character sheet for one tile size. Deterministic. */
export function generatePlaceholderArt(tileSize: number): PlaceholderArt {
  assertTileSize(tileSize);
  const rows = Math.ceil(PLACEHOLDER_TILES.length / TILESET_COLUMNS);
  const tileset = new RgbaImage(TILESET_COLUMNS * tileSize, rows * tileSize);
  PLACEHOLDER_TILES.forEach((def, index) => {
    drawTile(tileset, index, def, tileSize);
  });

  const character = new RgbaImage(FRAMES_PER_ROW * tileSize, DIRECTIONS.length * tileSize);
  DIRECTIONS.forEach((direction, row) => {
    for (let column = 0; column < FRAMES_PER_ROW; column += 1) drawFrame(character, row, column, direction, tileSize);
  });

  const tilesetFile: PlaceholderTilesetFile = {
    image: PLACEHOLDER_FILES.tilesetImage,
    columns: TILESET_COLUMNS,
    count: PLACEHOLDER_TILES.length,
    tiles: Object.fromEntries(
      PLACEHOLDER_TILES.flatMap(({ blocksMove, blocksSight, tall }, index) =>
        blocksMove || blocksSight || tall
          ? [
              [
                String(index),
                {
                  ...(blocksMove ? { blocksMove: true as const } : {}),
                  ...(blocksSight ? { blocksSight: true as const } : {}),
                  ...(tall ? { tall: true as const } : {}),
                },
              ],
            ]
          : [],
      ),
    ),
  };
  const animations: Record<string, { frames: number[]; ms: number }> = {};
  for (const [name, frames] of Object.entries(ANIMATIONS)) {
    const ms = ANIMATION_MS[name as keyof typeof ANIMATIONS];
    animations[name] = { frames: [...frames], ms };
  }
  DIRECTIONS.forEach((direction, row) => {
    for (const [name, frames] of Object.entries(ANIMATIONS)) {
      const ms = ANIMATION_MS[name as keyof typeof ANIMATIONS];
      animations[`${name}_${direction}`] = { frames: frames.map((f) => row * FRAMES_PER_ROW + f), ms };
    }
  });
  const spriteFile: PlaceholderSpriteFile = {
    image: PLACEHOLDER_FILES.characterImage,
    frameWidth: tileSize,
    frameHeight: tileSize,
    animations,
  };
  return { tileset, character, tilesetFile, spriteFile, ...generateExtraArt(tileSize) };
}
