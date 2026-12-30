import { type EntityId, ref } from '@flagstone-engine/schema';
import { defineComponent, defineEvent, defineIntent, defineModule, type MapInstance } from '@flagstone-engine/sim';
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
    /** The built object holds items: whoever may build on its plot (off plots: its builder) opens it. */
    container: z
      .strictObject({ slots: z.number().int().min(1).max(200).describe('How many stacks it holds.') })
      .optional()
      .describe('The built `object` holds items. Fewer slots later never delete what is in it.'),
    cost: z.array(Cost).default([]).describe('Items taken from the bag when it is built.'),
    icon: z
      .strictObject({ sprite: ref('sprites'), animation: z.string().default('idle') })
      .optional()
      .describe('Picture in the build window (default: the object sprite).'),
  })
  .refine((b) => (b.tile === undefined) !== (b.object === undefined), 'Give exactly one of `tile` or `object`.')
  .refine((b) => b.container === undefined || b.object !== undefined, {
    message: 'Only an `object` can be a `container`, not a `tile`.',
    path: ['container'],
  });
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

/**
 * Something was built at a tile. `entity` is the new object, or for a tile buildable the player who
 * built it.
 */
export const BuildPlaced = defineEvent({
  name: 'building:placed',
  schema: z.strictObject({ entity: z.number(), buildable: z.string(), ...tile }),
  broadcast: false,
});
/**
 * A player took down something built. `entity` is the object, which no longer exists, or for a tile
 * buildable the player who removed it.
 */
export const BuildRemoved = defineEvent({
  name: 'building:removed',
  schema: z.strictObject({ entity: z.number(), buildable: z.string(), ...tile }),
  broadcast: false,
});
/**
 * A plot's claim changed, by a player or by a server call. It is emitted in
 * the plot's map instance, or in another one while that instance is not
 * running, so read `instance` from the data.
 */
export const PlotChanged = defineEvent({
  name: 'building:plotChanged',
  schema: z.strictObject({
    /** The plot's map instance, `<map>#<instance>`. */
    instance: z.string(),
    plot: z.string(),
    /** `freed` is also an abandoned plot, and one whose guild ended. */
    what: z.enum(['claimed', 'freed', 'given', 'allowed', 'disallowed']),
    /** The owner now: `char:<n>`, `guild:<id>`, or null. */
    owner: z.string().nullable(),
    /** The owner before; the same as `owner` for `allowed` and `disallowed`. */
    previous: z.string().nullable(),
    /** The character allowed or disallowed (`char:<n>`), else null. */
    character: z.string().nullable(),
  }),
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
  events: { BuildPlaced, BuildRemoved, PlotChanged },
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
  not_empty: 'Empty it first',
  no_plot: 'You are not on a plot',
  claimed: 'Someone owns this plot',
  too_many_plots: 'You own enough plots',
  not_a_player: 'Nobody by that name is online',
  no_guild: 'You are not in a guild',
  not_allowed: 'Your guild rank may not do that',
  too_many_guild_plots: 'Your guild owns enough plots',
};

/** A claimed plot, as `plot` and `plots` answer it. */
export interface PlotClaim {
  /** The map instance, `<map>#<instance>`. */
  readonly instance: string;
  /** The `building_plot` entity's ID. */
  readonly plot: string;
  /** A character (`char:<n>`) or a guild (`guild:<id>`). */
  readonly owner: string;
  readonly ownerName: string;
  /** Characters allowed to build besides the owner: ID (`char:<n>`) -> name. */
  readonly allowed: Readonly<Record<string, string>>;
}

/**
 * Refuses building on a tile with a code, or has no opinion (undefined).
 * `buildable` is undefined when `mayBuild` asks about the tile in general.
 */
export type BuildRule = (
  instance: MapInstance,
  entity: EntityId,
  build: { readonly buildable: string | undefined; readonly x: number; readonly y: number; readonly floor: number },
) => string | undefined;

/** A built container, as a `ContainerRule` gets it. */
export interface BuiltContainer {
  readonly entity: EntityId;
  readonly buildable: string;
  /** Who built it (`char:<n>`). */
  readonly builder: string;
  readonly x: number;
  readonly y: number;
  readonly floor: number;
}

/**
 * Decides who may use built containers, in place of the usual rule. Return a
 * reject code, or undefined to let the player in. `usual` is what the usual
 * rule answers: return it for what this rule has no opinion on.
 */
export type ContainerRule = (
  instance: MapInstance,
  player: EntityId,
  container: BuiltContainer,
  usual: string | undefined,
) => string | undefined;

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
  /** A plot's claim in an instance (`<map>#<instance>`), or null while unclaimed. */
  plot(instanceKey: string, plotId: string): PlotClaim | null;
  /** Every claimed plot, or those of one owner (`char:<n>` or `guild:<id>`). */
  plots(owner?: string): readonly PlotClaim[];
  /**
   * Frees a plot, whoever owns it, online or not (what is built stays).
   * Trusted, like `givePlot` and `allowOnPlot`: no player is checked.
   * Rejects: `not_claimed`.
   */
  freePlot(instanceKey: string, plotId: string): { ok: true } | { ok: false; code: string };
  /**
   * Makes a character (`char:<n>`) or guild (`guild:<id>`) the owner of a
   * plot, claimed or not, past `maxPlots` and `maxGuildPlots`. What is built
   * stays; the players the last owner allowed are no longer allowed.
   * Rejects: `no_plot` (no such plot on that map), `unknown_owner`.
   */
  givePlot(instanceKey: string, plotId: string, owner: string): { ok: true } | { ok: false; code: string };
  /**
   * Lets a character (`char:<n>`, online or not) build on a claimed plot, or
   * stops letting them. Rejects: `not_claimed`, `unknown_character`.
   */
  allowOnPlot(
    instanceKey: string,
    plotId: string,
    character: string,
    allow: boolean,
  ): { ok: true } | { ok: false; code: string };
  /**
   * Whether plots and rules let a player build on a tile of the map they are
   * on. Not whether it is in range, free or paid for: `place` checks that.
   * Rejects: `not_here`, `needs_plot`, `not_your_plot`, or a rule's code.
   */
  mayBuild(
    entity: EntityId,
    at: { x: number; y: number; floor: number },
    buildable?: string,
  ): { ok: true } | { ok: false; code: string };
  /**
   * Adds a rule that may refuse a build, also one by `place`; nothing is paid
   * then. The first code is the answer. It cannot allow what plots refuse.
   */
  addRule(rule: BuildRule): void;
  /**
   * Replaces the rule for who may use built containers (default: whoever may
   * build on the plot; off plots only the builder). The last one set counts.
   */
  setContainerRule(rule: ContainerRule): void;
}

declare module '@flagstone-engine/sim' {
  interface ModuleApis {
    building: BuildingApi;
  }
}
