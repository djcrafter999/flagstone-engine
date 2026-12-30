import { z } from 'zod';

/** A tileset as the browser client needs it: the image grid and per-tile flags, drawing pass and animation. */
export const ClientTilesetSchema = z.strictObject({
  id: z.string(),
  /** Image URL. */
  image: z.string().min(1),
  columns: z.number().int().positive(),
  count: z.number().int().positive(),
  margin: z.number().int().min(0).default(0),
  spacing: z.number().int().min(0).default(0),
  tiles: z.record(
    z.string().regex(/^\d+$/),
    z.strictObject({
      blocksMove: z.boolean().default(false),
      blocksSight: z.boolean().default(false),
      tall: z.boolean().default(false),
      /** Time multiplier for stepping onto the tile (the client predicts steps with it). */
      moveCost: z.number().positive().default(1),
      animation: z.array(z.strictObject({ tile: z.number().int().min(0), ms: z.number().int().positive() })).optional(),
      /** Values for client modules (`light`, `particles`). */
      properties: z.record(z.string(), z.unknown()).optional(),
    }),
  ),
});
export type ClientTileset = z.output<typeof ClientTilesetSchema>;

/** A sprite sheet as the browser client needs it. */
export const ClientSpriteSchema = z.strictObject({
  id: z.string(),
  /** Image URL. */
  image: z.string().min(1),
  frameWidth: z.number().int().positive(),
  frameHeight: z.number().int().positive(),
  /** Point of the frame placed at the bottom centre of the tile, 0..1 (default bottom centre). */
  anchor: z.strictObject({ x: z.number().min(0).max(1), y: z.number().min(0).max(1) }).default({ x: 0.5, y: 1 }),
  animations: z.record(
    z.string().min(1),
    z.strictObject({
      frames: z.array(z.number().int().min(0)).min(1),
      ms: z.number().int().positive(),
      loop: z.boolean().default(true),
    }),
  ),
});
export type ClientSprite = z.output<typeof ClientSpriteSchema>;

/** `GET /game/content.json`: what a browser needs to draw the game. Image fields are URLs. */
export const ClientContentSchema = z.strictObject({
  id: z.string(),
  name: z.string(),
  tileSize: z.number().int().positive(),
  tickRate: z.number().int().positive(),
  /** Hide the floors above the player while one has a tile over it. */
  roofHiding: z.boolean().default(true),
  /** Whether players may step diagonally (the client predicts click-to-move paths with it). */
  allowDiagonal: z.boolean().default(false),
  /** Fewest tiles to show across and down when the window is big enough. */
  minTiles: z
    .strictObject({ across: z.number().int().positive(), down: z.number().int().positive() })
    .default({ across: 12, down: 12 }),
  /** Names and floating text on the map: their size in screen pixels, and which are drawn above darkness and weather. */
  mapText: z
    .strictObject({
      names: z.number().int().positive(),
      floating: z.number().int().positive(),
      aboveDark: z.enum(['none', 'own', 'all']).default('none'),
    })
    .default({ names: 10, floating: 11, aboveDark: 'none' }),
  /** When to show a button for each window that has a key. */
  windowButtons: z.enum(['touch', 'always', 'never']).default('touch'),
  /** How much larger the text of windows and HUD elements is than its normal 9 to 14 px. */
  uiTextScale: z.number().min(1).max(1.5).default(1),
  tilesets: z.array(ClientTilesetSchema),
  sprites: z.array(ClientSpriteSchema),
  /** Module content by type, then ID. Each module's client part parses its own. */
  content: z.record(z.string(), z.record(z.string(), z.unknown())).default({}),
});
export type ClientContent = z.output<typeof ClientContentSchema>;
