import { PNG } from 'pngjs';

/** An RGBA image. */
export interface Image {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array;
}

/** A grid of equal cells: `columns` x `rows` of `tileWidth` x `tileHeight`, after `margin`, `spacing` apart. */
export interface Grid {
  readonly tileWidth: number;
  readonly tileHeight: number;
  readonly margin: number;
  readonly spacing: number;
  readonly columns: number;
  readonly rows: number;
}

export function readPng(bytes: Uint8Array): Image {
  const png = PNG.sync.read(Buffer.from(bytes));
  return { width: png.width, height: png.height, data: png.data };
}

export function writePng(image: Image): Buffer {
  const png = new PNG({ width: image.width, height: image.height });
  png.data = Buffer.from(image.data);
  return PNG.sync.write(png);
}

const at = (img: Image, x: number, y: number): number => (y * img.width + x) * 4;

/** Grid cells that fit the image exactly with this cell size, margin and spacing, or null. */
export function gridFor(img: Image, tileWidth: number, tileHeight: number, margin = 0, spacing = 0): Grid | null {
  const cellsIn = (size: number, cell: number): number | null => {
    const inner = size - 2 * margin + spacing;
    return inner > 0 && inner % (cell + spacing) === 0 ? inner / (cell + spacing) : null;
  };
  const columns = cellsIn(img.width, tileWidth);
  const rows = cellsIn(img.height, tileHeight);
  return columns === null || rows === null ? null : { tileWidth, tileHeight, margin, spacing, columns, rows };
}

/** Top-left pixel of cell `i` (left to right, top to bottom). */
export function cellOrigin(grid: Grid, i: number): { x: number; y: number } {
  const cx = i % grid.columns;
  const cy = Math.floor(i / grid.columns);
  return {
    x: grid.margin + cx * (grid.tileWidth + grid.spacing),
    y: grid.margin + cy * (grid.tileHeight + grid.spacing),
  };
}

/** Whether every pixel of cell `i` is fully transparent. */
export function cellEmpty(img: Image, grid: Grid, i: number): boolean {
  const o = cellOrigin(grid, i);
  for (let y = o.y; y < o.y + grid.tileHeight; y++)
    for (let x = o.x; x < o.x + grid.tileWidth; x++) if ((img.data[at(img, x, y) + 3] ?? 0) !== 0) return false;
  return true;
}

function diff(img: Image, a: number, b: number): number {
  let d = 0;
  for (let k = 0; k < 4; k++) d += Math.abs((img.data[a + k] ?? 0) - (img.data[b + k] ?? 0));
  return d;
}

/**
 * How strongly the image changes at the cell edges compared with inside
 * cells: sheets drawn on a grid change at their edges. Higher is better.
 */
function edgeScore(img: Image, grid: Grid): number {
  let edge = 0;
  let edgeN = 0;
  let inner = 0;
  let innerN = 0;
  const stepX = grid.tileWidth + grid.spacing;
  const stepY = grid.tileHeight + grid.spacing;
  for (let y = 0; y < img.height; y += 1)
    for (let x = 1; x < img.width; x += 1) {
      const d = diff(img, at(img, x - 1, y), at(img, x, y));
      if ((x - grid.margin) % stepX === 0) {
        edge += d;
        edgeN++;
      } else {
        inner += d;
        innerN++;
      }
    }
  for (let y = 1; y < img.height; y += 1)
    for (let x = 0; x < img.width; x += 1) {
      const d = diff(img, at(img, x, y - 1), at(img, x, y));
      if ((y - grid.margin) % stepY === 0) {
        edge += d;
        edgeN++;
      } else {
        inner += d;
        innerN++;
      }
    }
  return edgeN === 0 ? 0 : (edge / edgeN + 1) / (inner / Math.max(1, innerN) + 1);
}

/** Whether the margin and spacing pixels (if any) all have one colour, as real gutters do. */
function guttersPlain(img: Image, grid: Grid): boolean {
  if (grid.margin === 0 && grid.spacing === 0) return true;
  const stepX = grid.tileWidth + grid.spacing;
  const stepY = grid.tileHeight + grid.spacing;
  const inCell = (v: number, step: number, cell: number): boolean =>
    v >= grid.margin && (v - grid.margin) % step < cell;
  let first = -1;
  for (let y = 0; y < img.height; y++)
    for (let x = 0; x < img.width; x++) {
      const cellPixel =
        inCell(x, stepX, grid.tileWidth) &&
        inCell(y, stepY, grid.tileHeight) &&
        x < img.width - grid.margin &&
        y < img.height - grid.margin;
      if (cellPixel) continue;
      const i = at(img, x, y);
      const v =
        ((img.data[i] ?? 0) << 24) |
        ((img.data[i + 1] ?? 0) << 16) |
        ((img.data[i + 2] ?? 0) << 8) |
        (img.data[i + 3] ?? 0);
      if (first === -1) first = v;
      else if (v !== first) return false;
    }
  return true;
}

/**
 * For sheets with transparency: the share of pixels next to a cell edge
 * whose drawing carries on across it. Sprites drawn on a grid stay inside
 * their cells, so the right grid scores (nearly) 0.
 */
function crossing(img: Image, grid: Grid): number {
  const stepX = grid.tileWidth + grid.spacing;
  const stepY = grid.tileHeight + grid.spacing;
  const opaque = (x: number, y: number): boolean => (img.data[at(img, x, y) + 3] ?? 0) > 0;
  let across = 0;
  let total = 0;
  for (let y = 0; y < img.height; y++)
    for (let x = grid.margin + stepX; x < img.width - grid.margin; x += stepX) {
      total++;
      if (opaque(x - 1 - grid.spacing, y) && opaque(x, y)) across++;
    }
  for (let y = grid.margin + stepY; y < img.height - grid.margin; y += stepY)
    for (let x = 0; x < img.width; x++) {
      total++;
      if (opaque(x, y - 1 - grid.spacing) && opaque(x, y)) across++;
    }
  return total === 0 ? 0 : across / total;
}

/**
 * Square grids that fit the image, best guess first. The preferred size
 * (the game's tileSize) wins when it fits. Otherwise sheets with
 * transparency get the smallest cells (16 px or more) that no drawing
 * crosses, and opaque sheets the grid whose cell edges stand out most.
 */
export function guessGrids(img: Image, preferred?: number): { grid: Grid; score: number }[] {
  const alpha = img.data.some((v, i) => i % 4 === 3 && v < 255);
  const out: { grid: Grid; score: number }[] = [];
  for (let size = 8; size <= Math.min(256, img.width, img.height); size++)
    for (const [margin, spacing] of [
      [0, 0],
      [0, 1],
      [1, 1],
      [1, 2],
    ] as const) {
      const grid = gridFor(img, size, size, margin, spacing);
      if (grid === null || (grid.columns === 1 && grid.rows === 1 && size !== preferred)) continue;
      if (!guttersPlain(img, grid)) continue;
      const small = size < 16 ? 0.5 : 0;
      const plain = margin === 0 && spacing === 0 ? 0 : 0.1;
      const score = alpha
        ? 10 - Math.min(10, crossing(img, grid) * 1000) - small - plain - size / 1024
        : edgeScore(img, grid) * (1 + Math.log2(size) / 16) - small - plain;
      out.push({ grid, score: score + (size === preferred ? 1000 : 0) });
    }
  return out.sort((a, b) => b.score - a.score);
}

const hex = (r: number, g: number, b: number): string =>
  `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`;

/** Opaque colours by how often they occur. */
export function palette(
  img: Image,
  top = 16,
): { colours: number; alpha: boolean; top: { hex: string; count: number }[] } {
  const counts = new Map<string, number>();
  let alpha = false;
  for (let i = 0; i < img.data.length; i += 4) {
    const a = img.data[i + 3] ?? 0;
    if (a < 255) alpha = true;
    if (a === 0) continue;
    const key = hex(img.data[i] ?? 0, img.data[i + 1] ?? 0, img.data[i + 2] ?? 0);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const sorted = [...counts].sort((a, b) => b[1] - a[1]);
  return { colours: counts.size, alpha, top: sorted.slice(0, top).map(([h, count]) => ({ hex: h, count })) };
}

/** 3x5 digits for cell numbers. */
const DIGITS = [
  '### #.# #.# #.# ###',
  '.#. ##. .#. .#. ###',
  '### ..# ### #.. ###',
  '### ..# .## ..# ###',
  '#.# #.# ### ..# ..#',
  '### #.. ### ..# ###',
  '### #.. ### #.# ###',
  '### ..# .#. .#. .#.',
  '### #.# ### #.# ###',
  '### #.# ### ..# ###',
].map((g) => g.split(' '));

/** A block of cells: `columns` x `rows` starting at cell column `col`, row `row`. */
export interface CellRegion {
  readonly col: number;
  readonly row: number;
  readonly columns: number;
  readonly rows: number;
}

/** The pixels of a block of cells, with a grid of just those cells. */
function crop(img: Image, grid: Grid, region: CellRegion): { img: Image; grid: Grid } {
  const o = cellOrigin(grid, region.row * grid.columns + region.col);
  const width = region.columns * (grid.tileWidth + grid.spacing) - grid.spacing;
  const height = region.rows * (grid.tileHeight + grid.spacing) - grid.spacing;
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++)
    data.set(img.data.subarray(at(img, o.x, o.y + y), at(img, o.x + width, o.y + y)), y * width * 4);
  return {
    img: { width, height, data },
    grid: { ...grid, margin: 0, columns: region.columns, rows: region.rows },
  };
}

/**
 * The image scaled up with the grid drawn on it and each cell's index in
 * its top-left corner: the sheet an agent looks at to name tiles and
 * frames. Cells are drawn about 64 px wide (the sheet at most 4096 px);
 * `region` draws only a block of cells, larger, with their real indices.
 */
export function contactSheet(full: Image, fullGrid: Grid, region?: CellRegion): Image {
  const part = region === undefined ? { img: full, grid: fullGrid } : crop(full, fullGrid, region);
  const img = part.img;
  const grid = part.grid;
  const label = (i: number): number =>
    region === undefined
      ? i
      : (region.row + Math.floor(i / grid.columns)) * fullGrid.columns + region.col + (i % grid.columns);
  const cell = Math.max(grid.tileWidth, grid.tileHeight);
  const longest = Math.max(img.width, img.height);
  const scale =
    region === undefined
      ? Math.max(1, Math.min(8, Math.ceil(64 / cell), Math.floor(4096 / longest)))
      : Math.max(1, Math.min(16, Math.floor(1536 / longest)));
  const width = img.width * scale;
  const height = img.height * scale;
  const data = new Uint8Array(width * height * 4);
  const put = (x: number, y: number, r: number, g: number, b: number): void => {
    if (x < 0 || y < 0 || x >= width || y >= height) return;
    const i = (y * width + x) * 4;
    data[i] = r;
    data[i + 1] = g;
    data[i + 2] = b;
    data[i + 3] = 255;
  };
  // Checkerboard under transparent pixels, then the image.
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const s = at(img, Math.floor(x / scale), Math.floor(y / scale));
      const a = (img.data[s + 3] ?? 0) / 255;
      const bg = ((x >> 3) + (y >> 3)) % 2 === 0 ? 60 : 80;
      put(
        x,
        y,
        Math.round((img.data[s] ?? 0) * a + bg * (1 - a)),
        Math.round((img.data[s + 1] ?? 0) * a + bg * (1 - a)),
        Math.round((img.data[s + 2] ?? 0) * a + bg * (1 - a)),
      );
    }
  const count = grid.columns * grid.rows;
  const cellPx = grid.tileWidth * scale;
  const digitScale = Math.max(1, Math.min(4, Math.floor(cellPx / 48)));
  for (let i = 0; i < count; i++) {
    const o = cellOrigin(grid, i);
    const x0 = o.x * scale;
    const y0 = o.y * scale;
    const w = grid.tileWidth * scale;
    const h = grid.tileHeight * scale;
    for (let x = x0; x < x0 + w; x++) {
      put(x, y0, 255, 0, 255);
      put(x, y0 + h - 1, 255, 0, 255);
    }
    for (let y = y0; y < y0 + h; y++) {
      put(x0, y, 255, 0, 255);
      put(x0 + w - 1, y, 255, 0, 255);
    }
    const text = String(label(i));
    const tw = text.length * 4 * digitScale + digitScale;
    if (tw + 2 > cellPx) continue;
    for (let y = 0; y < 7 * digitScale; y++) for (let x = 0; x < tw; x++) put(x0 + 1 + x, y0 + 1 + y, 0, 0, 0);
    [...text].forEach((ch, k) => {
      const glyph = DIGITS[Number(ch)] ?? [];
      glyph.forEach((row, gy) => {
        [...row].forEach((c, gx) => {
          if (c !== '#') return;
          for (let sy = 0; sy < digitScale; sy++)
            for (let sx = 0; sx < digitScale; sx++)
              put(
                x0 + 1 + digitScale + (k * 4 + gx) * digitScale + sx,
                y0 + 1 + digitScale + gy * digitScale + sy,
                255,
                255,
                0,
              );
        });
      });
    });
  }
  return { width, height, data };
}
