import { type EntityId, ref } from '@flagstone-engine/schema';
import { defineComponent, defineEvent, defineIntent, defineModule } from '@flagstone-engine/sim';
import { z } from 'zod';

const Cost = z.strictObject({
  item: ref('items', 'An item the build takes from the bag.'),
  count: z.number().int().min(1).default(1).describe('How many.'),
});

/** Something players can build: a tile on a layer, or an object (an entity with a sprite). */
export const BuildableSchema = z
  .strictObject({
    name: z.string().min(1).describe('Shown in the build window.'),
    /** A tile: `index` of `tileset` (the map must use that tileset), put on `layer`. */
    tile: z
      .strictObject({
        tileset: ref('tilesets', 'A tileset the maps you build on use.'),
        index: z.number().int().min(0).describe('Tile index in the tileset, from 0.'),
        layer: z.string().default('ground').describe('The map layer it goes on (the map must have it).'),
      })
      .optional()
      .describe('Build a tile (floor, wall): give this or `object`.'),
    /** An object: an entity with a sprite, blocking movement (and sight) as set. */
    object: z
      .strictObject({
        sprite: ref('sprites', 'Its sprite.'),
        animation: z.string().default('idle').describe('The animation it shows.'),
        blocks: z.boolean().default(true).describe('Blocks movement.'),
        blocksSight: z.boolean().default(false).describe('Blocks line of sight.'),
      })
      .optional()
      .describe('Build an object (a chest, a fence post): give this or `tile`.'),
    cost: z.array(Cost).default([]).describe('Items taken from the bag when it is built.'),
    icon: z
      .strictObject({ sprite: ref('sprites'), animation: z.string().default('idle') })
      .optional()
      .describe('Picture in the build window (default: the object sprite).'),
  })
  .refine((b) => (b.tile === undefined) !== (b.object === undefined), 'Give exactly one of `tile` or `object`.');
export type Buildable = z.output<typeof BuildableSchema>;

/** A plot players can claim (placed in entities.json): the tile it sits on is its top-left corner. */
export const BuildingPlotSchema = z.strictObject({
  width: z.number().int().min(1).max(64).describe('Width in tiles, from the entity eastwards.'),
  height: z.number().int().min(1).max(64).describe('Height in tiles, from the entity southwards.'),
  name: z.string().optional().describe('Shown to players (default: the entity ID).'),
});
export type BuildingPlot = z.output<typeof BuildingPlotSchema>;

/** The building module's config: the second element of its `modules` entry. */
export const BuildingConfigSchema = z.strictObject({
  /** How far (tiles, any direction, same floor) a player may build or remove. */
  range: z
    .number()
    .int()
    .min(1)
    .default(4)
    .describe('How far (tiles, any direction, same floor) a player may build or remove.'),
  /** Build only inside a plot one owns or is allowed on; false: also outside plots. */
  requirePlot: z
    .boolean()
    .default(false)
    .describe('Build only inside a plot one owns or is allowed on; false: also outside plots.'),
  /** Part of the cost given back when a player removes what they built (rounded down). */
  refund: z
    .number()
    .min(0)
    .max(1)
    .default(1)
    .describe('Part of the cost given back when a player removes what they built (rounded down).'),
  /** Most plots one character may own. */
  maxPlots: z.number().int().min(0).default(1).describe('Most plots one character may own.'),
  /** Most plots one guild may own (with the guilds module). */
  maxGuildPlots: z.number().int().min(0).default(1).describe('Most plots one guild may own (with the guilds module).'),
});
export type BuildingConfig = z.output<typeof BuildingConfigSchema>;

/** Who built an object (saved with the map instance). */
export const Built = defineComponent({
  id: 'building:built',
  schema: z.strictObject({ owner: z.string(), buildable: z.string() }),
  version: 1,
  persist: true,
  sync: 'observers',
});

/** The plot a player stands in, for the build window (null: none). */
export const PlotHere = defineComponent({
  id: 'building:plotHere',
  schema: z
    .strictObject({
      id: z.string(),
      name: z.string(),
      /** Owner's character name, or the guild's name for a guild plot; null while unclaimed. */
      owner: z.string().nullable(),
      /** Owned by a guild (`owner` is its name). */
      guild: z.boolean(),
      /** You manage it: you own it, or it is your guild's and your rank has `plots`. */
      mine: z.boolean(),
      canBuild: z.boolean(),
      /** Unclaimed, and your guild rank may claim it for the guild. */
      canClaimForGuild: z.boolean(),
      allowed: z.array(z.string()),
    })
    .nullable(),
  version: 1,
  persist: false,
  sync: 'owner',
});

const tile = { x: z.number().int().min(0), y: z.number().int().min(0), floor: z.number().int() };

/** Build `buildable` on a tile. */
export const PlaceIntent = defineIntent({
  name: 'building:place',
  schema: z.strictObject({ buildable: z.string().max(128), ...tile }),
});
/** Remove what you built on a tile (an object first, then a tile). */
export const RemoveIntent = defineIntent({ name: 'building:remove', schema: z.strictObject(tile) });
/** Claim the unclaimed plot you stand in, for yourself or (with the guilds module) for your guild. */
export const ClaimIntent = defineIntent({
  name: 'building:claim',
  schema: z.strictObject({ for: z.enum(['self', 'guild']).optional() }),
});
/** Give up the plot you stand in (what is built stays). */
export const AbandonIntent = defineIntent({ name: 'building:abandon', schema: z.strictObject({}) });
/** Let a player (by character name, online) build on your plot, or stop letting them. */
export const AllowIntent = defineIntent({
  name: 'building:allow',
  schema: z.strictObject({ name: z.string().min(1).max(32), allow: z.boolean() }),
});

export const BuildPlaced = defineEvent({
  name: 'building:placed',
  schema: z.strictObject({ entity: z.number(), buildable: z.string(), ...tile }),
  broadcast: false,
});
export const BuildRemoved = defineEvent({
  name: 'building:removed',
  schema: z.strictObject({ entity: z.number(), buildable: z.string(), ...tile }),
  broadcast: false,
});

/** The building module's definition, shared by its server and browser parts. */
export const buildingModule = defineModule({
  id: 'building',
  version: '0.1.0',
  dependsOn: ['inventory'],
  optionalDependsOn: ['guilds'],
  configSchema: BuildingConfigSchema,
  contentTypes: { buildables: BuildableSchema },
  entityTypes: { building_plot: BuildingPlotSchema },
  components: { Built, PlotHere },
  intents: { PlaceIntent, RemoveIntent, ClaimIntent, AbandonIntent, AllowIntent },
  events: { BuildPlaced, BuildRemoved },
});

/** Reject codes of the building intents, with text for players. */
export const BUILD_REASONS: Readonly<Record<string, string>> = {
  unknown_buildable: 'Unknown buildable',
  not_here: 'Nothing can be built on this map',
  too_far: 'Too far away',
  blocked: 'Something is in the way',
  needs_plot: 'Build on a plot you own',
  not_your_plot: 'Not your plot',
  wrong_tileset: 'That does not fit this map',
  missing_items: 'You do not have the materials',
  nothing_yours: 'Nothing of yours is there',
  no_plot: 'You are not on a plot',
  claimed: 'Someone owns this plot',
  too_many_plots: 'You own enough plots',
  not_a_player: 'Nobody by that name is online',
  no_guild: 'You are not in a guild',
  not_allowed: 'Your guild rank may not do that',
  too_many_guild_plots: 'Your guild owns enough plots',
};

/** The building module's public server API: `ctx.use('building')`. */
export interface BuildingApi {
  readonly config: BuildingConfig;
  /** Builds as the player would (every check, cost taken). */
  place(
    entity: EntityId,
    buildable: string,
    at: { x: number; y: number; floor: number },
  ): { ok: true } | { ok: false; code: string };
  /** Removes what the player built there (refund given). */
  remove(entity: EntityId, at: { x: number; y: number; floor: number }): { ok: true } | { ok: false; code: string };
  /** Claims the plot the player stands in, as the player would: for them or (`for: 'guild'`) their guild. */
  claim(entity: EntityId, options?: { for?: 'self' | 'guild' }): { ok: true } | { ok: false; code: string };
  /** Gives up the plot the player stands in, as the player would (what is built stays). */
  abandon(entity: EntityId): { ok: true } | { ok: false; code: string };
  /** The owner of a plot in an instance: a character (`char:<n>`), a guild (`guild:<id>`), or null. */
  plotOwner(instanceKey: string, plotId: string): string | null;
}

declare module '@flagstone-engine/sim' {
  interface ModuleApis {
    building: BuildingApi;
  }
}
