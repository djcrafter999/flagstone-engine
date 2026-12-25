import { GLYPH_HEIGHT, textWidth } from './font.ts';
import { inkFor, type Rgba, RgbaImage, shade } from './image.ts';

/** A placeholder creature: one row of the creature sheet (idle, walk 1, walk 2). */
export interface PlaceholderCreature {
  readonly name: string;
  readonly body: Rgba;
  readonly eye: Rgba;
  /** Body width and height as shares of the tile. */
  readonly w: number;
  readonly h: number;
  /** Number of legs drawn under the body (2 or more). */
  readonly legs: number;
}

/** Creatures in sheet row order; each becomes `<name>.sprite.json`. */
export const PLACEHOLDER_CREATURES: readonly PlaceholderCreature[] = [
  { name: 'rat', body: [132, 112, 100, 255], eye: [220, 40, 40, 255], w: 0.6, h: 0.32, legs: 2 },
  { name: 'lurker', body: [92, 60, 128, 255], eye: [250, 220, 60, 255], w: 0.85, h: 0.55, legs: 4 },
];

/** A placeholder item icon: a coloured shape with a two-letter label. */
export interface PlaceholderItem {
  readonly name: string;
  readonly code: string;
  readonly color: Rgba;
  readonly shape: 'round' | 'bottle' | 'blade' | 'helm' | 'square';
}

/** Item icons in sheet order; each is an animation of `items.sprite.json`. */
export const PLACEHOLDER_ITEMS: readonly PlaceholderItem[] = [
  { name: 'coin', code: 'CO', color: [236, 196, 64, 255], shape: 'round' },
  { name: 'tail', code: 'TA', color: [196, 150, 140, 255], shape: 'square' },
  { name: 'fang', code: 'FA', color: [236, 232, 214, 255], shape: 'blade' },
  { name: 'potion', code: 'PO', color: [220, 60, 72, 255], shape: 'bottle' },
  { name: 'sword', code: 'SW', color: [180, 196, 212, 255], shape: 'blade' },
  { name: 'helmet', code: 'HE', color: [150, 150, 164, 255], shape: 'helm' },
  { name: 'shield', code: 'SH', color: [120, 84, 52, 255], shape: 'round' },
  { name: 'ring', code: 'RI', color: [96, 200, 210, 255], shape: 'round' },
  // Skill icons and projectiles (skills module).
  { name: 'bolt', code: 'BO', color: [250, 140, 40, 255], shape: 'round' },
  { name: 'frost', code: 'FR', color: [150, 210, 250, 255], shape: 'round' },
  { name: 'heal', code: 'HL', color: [110, 210, 110, 255], shape: 'square' },
  { name: 'venom', code: 'VE', color: [120, 190, 60, 255], shape: 'bottle' },
  // A thing to build (building module).
  { name: 'chest', code: 'CH', color: [176, 118, 62, 255], shape: 'helm' },
];
/** Icons per row in the item sheet. */
export const ITEM_COLUMNS = 4;

/** A sprite content file (docs/03-content-and-maps.md). */
export interface SpriteFile {
  readonly image: string;
  readonly frameWidth: number;
  readonly frameHeight: number;
  readonly animations: Readonly<Record<string, { readonly frames: readonly number[]; readonly ms: number }>>;
}

export const EXTRA_FILES = {
  creatureImage: 'placeholder-creatures.png',
  itemImage: 'placeholder-items.png',
  items: 'items.sprite.json',
} as const;

const label = (image: RgbaImage, text: string, x: number, y: number, w: number, h: number, bg: Rgba, size: number) => {
  if (size < 16) return;
  const scale = Math.max(1, Math.floor(size / 16));
  image.drawText(
    text,
    x + Math.floor((w - textWidth(text) * scale) / 2),
    y + Math.floor((h - GLYPH_HEIGHT * scale) / 2),
    inkFor(bg),
    scale,
  );
};

function drawCreature(image: RgbaImage, row: number, column: number, c: PlaceholderCreature, size: number): void {
  const x0 = column * size;
  const y0 = row * size;
  const unit = Math.max(1, Math.floor(size / 16));
  const w = Math.max(2, Math.round(size * c.w));
  const h = Math.max(2, Math.round(size * c.h));
  const legH = Math.max(1, Math.round(size * 0.12));
  const bob = column === 1 ? unit : 0;
  const x = x0 + Math.floor((size - w) / 2);
  const y = y0 + size - legH - h - bob;
  // Legs: alternate pairs lift on the two walk frames.
  const legW = Math.max(1, unit * 2);
  for (let i = 0; i < c.legs; i++) {
    const lx = x + Math.round(((w - legW) * i) / Math.max(1, c.legs - 1));
    const lift = (column === 1 && i % 2 === 0) || (column === 2 && i % 2 === 1) ? unit * 2 : 0;
    image.fillRect(lx, y + h, legW, legH - lift + bob, shade(c.body, -50));
  }
  image.fillRect(x, y, w, h, c.body);
  image.fillRect(x, y, w, unit, shade(c.body, 40));
  const eye = Math.max(1, unit * 2);
  image.fillRect(x + unit * 2, y + unit * 2, eye, eye, c.eye);
  image.fillRect(x + w - unit * 2 - eye, y + unit * 2, eye, eye, c.eye);
  label(image, c.name.charAt(0).toUpperCase(), x, y + eye, w, h - eye, c.body, size);
}

function drawItem(image: RgbaImage, index: number, item: PlaceholderItem, size: number): void {
  const x0 = (index % ITEM_COLUMNS) * size;
  const y0 = Math.floor(index / ITEM_COLUMNS) * size;
  const m = Math.max(1, Math.round(size * 0.15));
  const dark = shade(item.color, -60);
  const inner = size - 2 * m;
  switch (item.shape) {
    case 'round':
      // An octagon-ish disc.
      image.fillRect(x0 + m + Math.floor(inner / 4), y0 + m, inner - 2 * Math.floor(inner / 4), inner, item.color);
      image.fillRect(x0 + m, y0 + m + Math.floor(inner / 4), inner, inner - 2 * Math.floor(inner / 4), item.color);
      break;
    case 'bottle':
      image.fillRect(x0 + Math.floor(size / 2) - Math.floor(m / 2), y0 + m, m, m, dark);
      image.fillRect(x0 + m, y0 + 2 * m, inner, inner - m, item.color);
      break;
    case 'blade':
      image.fillRect(x0 + Math.floor(size / 2) - Math.floor(m / 2), y0 + m, Math.max(1, m), inner - m, item.color);
      image.fillRect(x0 + m * 2, y0 + size - 2 * m - m, inner - 2 * m, Math.max(1, Math.floor(m / 2)), dark);
      image.fillRect(x0 + Math.floor(size / 2) - Math.floor(m / 2), y0 + size - 2 * m, Math.max(1, m), m, dark);
      break;
    case 'helm':
      image.fillRect(x0 + m, y0 + m * 2, inner, inner - m * 2, item.color);
      image.fillRect(x0 + m * 2, y0 + m, inner - m * 2, m, item.color);
      image.fillRect(x0 + m, y0 + size - m * 2, inner, Math.max(1, Math.floor(m / 2)), dark);
      break;
    case 'square':
      image.fillRect(x0 + m, y0 + m, inner, inner, item.color);
      break;
  }
  image.strokeRect(x0 + m - 1, y0 + m - 1, inner + 2, inner + 2, dark);
  label(image, item.code, x0, y0 + Math.floor(size / 2), size, Math.floor(size / 2), [0, 0, 0, 255], size);
}

/** Creature sheet, item sheet and their sprite files. Deterministic. */
export interface ExtraArt {
  readonly creatures: RgbaImage;
  readonly items: RgbaImage;
  /** `<name>.sprite.json` for each creature. */
  readonly creatureFiles: Readonly<Record<string, SpriteFile>>;
  readonly itemsFile: SpriteFile;
}

export function generateExtraArt(size: number): ExtraArt {
  const creatures = new RgbaImage(3 * size, PLACEHOLDER_CREATURES.length * size);
  const creatureFiles: Record<string, SpriteFile> = {};
  PLACEHOLDER_CREATURES.forEach((c, row) => {
    for (let column = 0; column < 3; column++) drawCreature(creatures, row, column, c, size);
    creatureFiles[c.name] = {
      image: EXTRA_FILES.creatureImage,
      frameWidth: size,
      frameHeight: size,
      animations: {
        idle: { frames: [row * 3], ms: 1000 },
        walk: { frames: [row * 3 + 1, row * 3 + 2], ms: 150 },
      },
    };
  });
  const items = new RgbaImage(ITEM_COLUMNS * size, Math.ceil(PLACEHOLDER_ITEMS.length / ITEM_COLUMNS) * size);
  const animations: Record<string, { frames: number[]; ms: number }> = { idle: { frames: [0], ms: 1000 } };
  PLACEHOLDER_ITEMS.forEach((item, i) => {
    drawItem(items, i, item, size);
    animations[item.name] = { frames: [i], ms: 1000 };
  });
  return {
    creatures,
    items,
    creatureFiles,
    itemsFile: { image: EXTRA_FILES.itemImage, frameWidth: size, frameHeight: size, animations },
  };
}
