import { z } from 'zod';

declare const brand: unique symbol;

/** A value of type `T` tagged so that IDs of different kinds cannot be mixed up. */
export type Brand<T, B extends string> = T & { readonly [brand]: B };

/** A content ID: `namespace:name`, lowercase letters, digits, `_` and `-`. */
export const CONTENT_ID_PATTERN = /^[a-z0-9_-]+:[a-z0-9_-]+$/;
/** A game ID, which is also the game's content namespace. */
export const GAME_ID_PATTERN = /^[a-z0-9_-]+$/;

/** A checked game ID. */
export type GameId = Brand<string, 'GameId'>;
/** A checked map ID, such as `starter:town`. */
export type MapId = Brand<string, 'MapId'>;
/** A checked tileset ID, such as `starter:placeholder`. */
export type TilesetId = Brand<string, 'TilesetId'>;
/** A checked sprite ID, such as `starter:character`. */
export type SpriteId = Brand<string, 'SpriteId'>;
/** An entity's ID inside one world. Positive integer. */
export type EntityId = Brand<number, 'EntityId'>;

const contentId = <B extends string>() =>
  z
    .string()
    .regex(CONTENT_ID_PATTERN, 'Expected an ID of the form namespace:name, e.g. starter:town.')
    .transform((s) => s as Brand<string, B>);

export const GameIdSchema = z
  .string()
  .regex(GAME_ID_PATTERN, 'Expected lowercase letters, digits, _ or -.')
  .transform((s) => s as GameId);
export const MapIdSchema = contentId<'MapId'>();
export const TilesetIdSchema = contentId<'TilesetId'>();
export const SpriteIdSchema = contentId<'SpriteId'>();
export const EntityIdSchema = z
  .number()
  .int()
  .positive()
  .transform((n) => n as EntityId);
