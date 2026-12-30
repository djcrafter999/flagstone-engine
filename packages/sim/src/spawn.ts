import type { EntityId } from '@flagstone-engine/schema';
import {
  Blocker,
  type Direction,
  type FloorPoint,
  Movement,
  Name,
  PlayerControlled,
  Position,
  Sprite,
} from './components.ts';
import type { MapInstance } from './instance.ts';

/** The character to spawn and where. */
export interface SpawnCharacterOptions {
  readonly name: string;
  readonly characterId: string;
  readonly spriteId: string;
  readonly speedMs: number;
  /** Preferred tile; the nearest free tile is used if it is taken. */
  readonly near: FloorPoint;
  readonly facing?: Direction;
}

/** Spawns a player-controlled character. Returns null if the map has no free tile. */
export function spawnCharacter(instance: MapInstance, options: SpawnCharacterOptions): EntityId | null {
  const tile = instance.findFreeTile(options.near);
  if (tile === null) return null;
  const id = instance.entities.create();
  instance.entities.set(id, Position, { x: tile.x, y: tile.y, floor: tile.floor, facing: options.facing ?? 'south' });
  instance.entities.set(id, Movement, { speedMs: options.speedMs, path: [], step: null });
  instance.entities.set(id, Sprite, { spriteId: options.spriteId, animation: 'idle' });
  instance.entities.set(id, Blocker, { movement: true, sight: false });
  instance.entities.set(id, Name, { name: options.name });
  instance.entities.set(id, PlayerControlled, { characterId: options.characterId });
  return id;
}
