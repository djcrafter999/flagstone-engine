import { z } from 'zod';
import { GameIdSchema, MapIdSchema, SpriteIdSchema } from './ids.ts';

/**
 * `flagstone.config.ts`: project settings (03-content-and-maps.md).
 * Tilesets, sprites and maps live in `content/` and are found by path.
 */
export const GameConfigSchema = z.strictObject({
  /** Game ID: lowercase letters, digits, _ or -. Prefixes every content ID (<id>:<name>). */
  id: GameIdSchema.describe('Game ID: lowercase letters, digits, _ or -. Prefixes every content ID (<id>:<name>).'),
  /** Shown title of the game. */
  name: z.string().min(1).describe('Shown title of the game.'),
  /** Game version, free text. */
  version: z.string().min(1).default('0.0.0').describe('Game version, free text.'),
  /** Pixel size of a square tile. Every tileset uses it. */
  tileSize: z.number().int().positive().max(256).describe('Pixel size of a square tile. Every tileset uses it.'),
  /** Simulation ticks per second. */
  tickRate: z.number().int().min(1).max(120).default(20).describe('Simulation ticks per second.'),
  /** How far players see, in tiles. */
  viewRadius: z.number().int().min(4).max(128).default(16).describe('How far players see, in tiles.'),
  /**
   * Fewest tiles a screen shows across and down. The browser picks the largest whole zoom that still shows
   * both, and never less than 1, so a small window can show fewer.
   */
  minTiles: z
    .strictObject({
      across: z.number().int().min(1).max(256).default(12),
      down: z.number().int().min(1).max(256).default(12),
    })
    .prefault({})
    .describe(
      'Fewest tiles a screen shows across and down. The browser picks the largest whole zoom that still shows both, and never less than 1, so a small window can show fewer.',
    ),
  /** Text drawn on the map: its size, in screen pixels at every zoom, and whether darkness covers it. */
  mapText: z
    .strictObject({
      names: z.number().int().min(6).max(48).default(10).describe('Size of the names over characters and items.'),
      floating: z
        .number()
        .int()
        .min(6)
        .max(48)
        .default(11)
        .describe('Size of text that rises and fades: damage, speech, "Level 2!".'),
      aboveDark: z
        .enum(['none', 'own', 'all'])
        .default('none')
        .describe(
          'What is drawn above darkness and weather: nothing; `own`: the name of the player, the name, bars and ring of the target, and floating text; `all`: every name, which gives away who stands in the dark.',
        ),
    })
    .prefault({})
    .describe(
      'Text drawn on the map: its size, in screen pixels at every zoom, and whether darkness covers it. Larger names overlap more in crowds.',
    ),
  /** When the page shows a row of buttons, one for each window that has a key. */
  windowButtons: z
    .enum(['touch', 'always', 'never'])
    .default('touch')
    .describe(
      'When the page shows a row of buttons, one for each window that has a key: on touch screens, always or never.',
    ),
  /** Size of the text in windows and HUD elements, 1 to 1.5 times the normal 9 to 14 px. */
  uiTextScale: z
    .number()
    .min(1)
    .max(1.5)
    .default(1)
    .describe('Size of the text in windows and HUD elements, 1 to 1.5 times the normal 9 to 14 px.'),
  /** Whether players may step diagonally. */
  allowDiagonal: z.boolean().default(false).describe('Whether players may step diagonally.'),
  /** Hide floors above a player standing under them. */
  roofHiding: z.boolean().default(true).describe('Hide floors above a player standing under them.'),
  /** Map new characters start on: <game id>:<map name>. */
  startMap: MapIdSchema.describe('Map new characters start on: <game id>:<map name>.'),
  /** Tile new characters start on, on startMap. */
  startPosition: z
    .strictObject({
      x: z.number().int().min(0),
      y: z.number().int().min(0),
      floor: z.number().int().default(0),
    })
    .describe('Tile new characters start on, on startMap.'),
  /** The character every player gets. */
  player: z
    .strictObject({
      sprite: SpriteIdSchema.describe(
        'Sprite of every player character: <game id>:<sprite name>; needs idle and walk animations.',
      ),
      speedMs: z.number().int().positive().default(200).describe('Time a player takes to walk one tile.'),
    })
    .describe('The character every player gets.'),
  /** `[module, config]` pairs (05-modules.md), checked when the server or client sets the modules up. */
  modules: z
    .array(z.unknown())
    .default([])
    .describe('Enabled modules as [module, config] pairs; see `flagstone docs modules`.'),
  /** Server settings for `flagstone dev` and production. */
  server: z
    .strictObject({
      /** Default HTTP and WebSocket port. */
      port: z.number().int().min(0).max(65535).default(3000).describe('Default HTTP and WebSocket port.'),
      /** How often changed characters and maps are saved. */
      saveIntervalMs: z
        .number()
        .int()
        .min(1000)
        .default(10_000)
        .describe('How often changed characters and maps are saved.'),
      /** Whether new accounts may register. */
      registration: z.enum(['open', 'closed']).default('open').describe('Whether new accounts may register.'),
      /** How long a login stays valid. */
      sessionDays: z.number().min(0.01).max(365).default(30).describe('How long a login stays valid.'),
      /** Login limits: failed attempts allowed per account and per IP within `windowMs`. */
      loginLimit: z
        .strictObject({
          perAccount: z.number().int().min(1).default(5),
          perIp: z.number().int().min(1).default(20),
          windowMs: z.number().int().min(1000).default(300_000),
        })
        .prefault({})
        .describe('Login limits: failed attempts allowed per account and per IP within `windowMs`.'),
      /** How long a disconnected character stays in the world, waiting for a reconnect (04-protocol.md). */
      lingerMs: z
        .number()
        .int()
        .min(0)
        .max(600_000)
        .default(10_000)
        .describe('How long a disconnected character stays in the world, waiting for a reconnect (04-protocol.md).'),
      /** Characters one account may have. */
      maxCharacters: z.number().int().min(1).max(50).default(5).describe('Characters one account may have.'),
      /** Open game connections one remote IP may hold; loopback is not limited. */
      connectionsPerIp: z
        .number()
        .int()
        .min(1)
        .default(16)
        .describe('Open game connections one remote IP may hold; loopback is not limited.'),
      /** Accounts one IP may register within an hour. */
      registerPerIpPerHour: z
        .number()
        .int()
        .min(1)
        .default(10)
        .describe('Accounts one IP may register within an hour.'),
    })
    .prefault({}),
});
/** The game config as written, before defaults are filled in: what `defineGame` takes. */
export type GameConfigInput = z.input<typeof GameConfigSchema>;
export type GameConfig = z.output<typeof GameConfigSchema>;

/** Marks the default export of `flagstone.config.ts`; the loader validates it. */
export function defineGame(config: GameConfigInput): GameConfigInput {
  return config;
}
