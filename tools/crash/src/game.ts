import { combat } from '@flagstone-engine/combat';
import { inventory } from '@flagstone-engine/inventory';
import { Bag, GroundItem } from '@flagstone-engine/inventory/shared';
import {
  defineServer,
  type InstanceSave,
  type SaveBatch,
  type SavedComponents,
  type SavedEntity,
  type SavedTileOverride,
  type Storage,
} from '@flagstone-engine/server';
import { defineIntent, defineModule } from '@flagstone-engine/sim';
import { stats } from '@flagstone-engine/stats';
import { asciiGame, type GameFolderSpec } from '@flagstone-engine/testkit';
import { trade } from '@flagstone-engine/trade';
import { z } from 'zod';

/** The crash test's game: one room that keeps what lies on its floor, two players, gems and coins. */
export const TICK_RATE = 20;
export const SAVE_INTERVAL_MS = 1000;
export const SAVE_TICKS = (SAVE_INTERVAL_MS / 1000) * TICK_RATE;
export const PLAYERS = ['ada', 'bob'] as const;
export const GEM = 'test:gem';
/** What each player starts with; the totals never change, whatever is lost. */
export const START_GEMS = 10;
export const START_COINS = 100;

/**
 * Walls that cost a gem: `crash:wall` puts a wall tile on the map and takes
 * a gem from the bag, or takes the wall down and gives the gem back. Both
 * change in one tick, so a save that splits the map's tiles from the
 * characters shows up as a gem too many or too few.
 */
export const WALL = 2;
const WALL_ROW = 3;
const WallIntent = defineIntent({ name: 'crash:wall', schema: z.strictObject({ x: z.number().int().min(1).max(10) }) });
const walls = defineServer(
  defineModule({ id: 'crash', version: '1.0.0', dependsOn: ['inventory'], intents: { WallIntent } }),
  (ctx) => {
    const items = ctx.use('inventory');
    ctx.intent(WallIntent, (instance, entity, { x }) => {
      if (instance.tileAt(x, WALL_ROW, 0, 'ground') === WALL) {
        instance.clearTile(x, WALL_ROW, 0, 'ground');
        items.give(entity, GEM, 1);
      } else {
        if (!items.take(entity, GEM, 1)) return { ok: false, code: 'no_gem' };
        instance.setTile(x, WALL_ROW, 0, 'ground', WALL);
      }
      return { ok: true };
    });
  },
);

export function crashGame(): GameFolderSpec {
  return asciiGame(['############', '#..........#', '#..........#', '#..........#', '############'], {
    persistence: { entities: true, tiles: true },
    config: {
      tickRate: TICK_RATE,
      modules: [
        [stats, {}],
        [inventory, { decayMs: 24 * 3_600_000 }],
        [combat, {}],
        [trade, {}],
        [walls, {}],
      ],
      server: { lingerMs: 0, saveIntervalMs: SAVE_INTERVAL_MS },
    },
    files: { 'content/items/gem.json': { name: 'Gem', stackable: true, maxStack: 99 } },
  });
}

/** A character as the crash test compares it. */
export interface CharacterState {
  readonly x: number;
  readonly y: number;
  readonly gems: number;
  readonly coins: number;
}

/** Characters by name, and gems on the ground plus gems spent on walls by `<map>/<instance>`. */
export interface WorldState {
  readonly characters: Readonly<Record<string, CharacterState>>;
  readonly ground: Readonly<Record<string, number>>;
  readonly walls: Readonly<Record<string, number>>;
}

export function characterState(place: { x: number; y: number }, bag: unknown): CharacterState {
  const b = Bag.schema.parse(bag);
  const gems = b.slots.reduce((n, s) => n + (s?.item === GEM ? s.count : 0), 0);
  return { x: place.x, y: place.y, gems, coins: b.currency };
}

const savedBag = (components: SavedComponents): unknown => components[Bag.id]?.data ?? { slots: [], currency: 0 };

export function groundGems(entities: readonly { components: SavedComponents }[]): number {
  let n = 0;
  for (const e of entities) {
    const data = e.components[GroundItem.id]?.data;
    if (data === undefined) continue;
    const g = GroundItem.schema.parse(data);
    if (g.item === GEM) n += g.count;
  }
  return n;
}

export const wallCount = (tiles: readonly { tile: number }[]): number => tiles.filter((t) => t.tile === WALL).length;

/** An instance's tiles and entities once `save` is written over what the database holds now. */
function afterSave(save: InstanceSave, storage: Storage): { entities: SavedEntity[]; tiles: SavedTileOverride[] } {
  const now = storage.loadInstance(save.mapId, save.instance);
  const gone = new Set(save.entityChanges?.removed);
  const set = save.entityChanges?.set ?? [];
  for (const e of set) gone.add(e.key);
  const at = (t: { x: number; y: number }): string => `${t.x},${t.y}`;
  const cells = new Set([...(save.tileChanges?.removed ?? []), ...(save.tileChanges?.set ?? [])].map(at));
  return {
    entities: [...(save.entities ?? now?.entities ?? []).filter((e) => !gone.has(e.key)), ...set],
    tiles: [...(save.tiles ?? now?.tiles ?? []).filter((t) => !cells.has(at(t))), ...(save.tileChanges?.set ?? [])],
  };
}

/** What the database holds of a save batch's records once it is written, in the same terms. */
export function batchState(batch: SaveBatch, storage: Storage): WorldState {
  const characters: Record<string, CharacterState> = {};
  for (const c of batch.characters ?? []) {
    const name = storage.characterById(c.id)?.name ?? `#${c.id}`;
    characters[name] = characterState(c, savedBag(c.components));
  }
  const ground: Record<string, number> = {};
  const walls: Record<string, number> = {};
  for (const i of batch.instances ?? []) {
    const after = afterSave(i, storage);
    ground[`${i.mapId}/${i.instance}`] = groundGems(after.entities);
    walls[`${i.mapId}/${i.instance}`] = wallCount(after.tiles);
  }
  return { characters, ground, walls };
}

/** What the database holds. */
export function storedState(storage: Storage): WorldState {
  const characters: Record<string, CharacterState> = {};
  for (const name of PLAYERS) {
    const c = storage.characterByName(name);
    if (c !== undefined) characters[name] = characterState(c, savedBag(c.components));
  }
  const ground: Record<string, number> = {};
  const walls: Record<string, number> = {};
  for (const i of storage.listInstances()) {
    const record = storage.loadInstance(i.mapId, i.instance);
    ground[`${i.mapId}/${i.instance}`] = groundGems(record?.entities ?? []);
    walls[`${i.mapId}/${i.instance}`] = wallCount(record?.tiles ?? []);
  }
  return { characters, ground, walls };
}

const nonZero = (counts: Readonly<Record<string, number>>): Record<string, number> =>
  Object.fromEntries(Object.entries(counts).filter(([, n]) => n > 0));

/** The state without empty ground and wall records, which a database may or may not have yet. */
export function normalized(state: WorldState): WorldState {
  return {
    characters: state.characters,
    ground: nonZero(state.ground),
    walls: nonZero(state.walls),
  };
}

/** A state with the records of a later save written over it. */
export function applySave(state: WorldState, save: WorldState): WorldState {
  return {
    characters: { ...state.characters, ...save.characters },
    ground: { ...state.ground, ...save.ground },
    walls: { ...state.walls, ...save.walls },
  };
}

export function totals(state: WorldState): { gems: number; coins: number } {
  const chars = Object.values(state.characters);
  const sum = (counts: Readonly<Record<string, number>>): number => Object.values(counts).reduce((n, g) => n + g, 0);
  return {
    gems: chars.reduce((n, c) => n + c.gems, 0) + sum(state.ground) + sum(state.walls),
    coins: chars.reduce((n, c) => n + c.coins, 0),
  };
}

/** How a run of the child ends (`src/child.ts`). */
export type CrashPlan =
  /** SIGKILL right after this tick, between saves. */
  | { readonly kind: 'atTick'; readonly tick: number }
  /**
   * SIGKILL inside a save, after every row is written and before COMMIT:
   * the first interval save at or after `fromTick`, or the `nth` other save
   * (a trade's, a logout's).
   */
  | { readonly kind: 'inSave'; readonly save: 'interval'; readonly fromTick: number }
  | { readonly kind: 'inSave'; readonly save: 'other'; readonly nth: number }
  /** SIGKILL right after the `nth` other save commits, before the next interval save. */
  | { readonly kind: 'afterSave'; readonly nth: number }
  /** Play until the test kills the process from outside. */
  | { readonly kind: 'external' };

/** One line of the child's journal. */
export type JournalLine =
  /** What the database holds before the first tick of this run (after the starting items, on the first run). */
  | { readonly type: 'ready'; readonly state: WorldState }
  /** The live world at the end of a tick. */
  | { readonly type: 'tick'; readonly tick: number; readonly state: WorldState }
  /** A save about to start; `dies`: the plan cuts it off before COMMIT. */
  | {
      readonly type: 'saving';
      readonly tick: number;
      readonly kind: 'interval' | 'other';
      readonly state: WorldState;
      readonly dies: boolean;
    }
  /** The last `saving` committed. */
  | { readonly type: 'saved'; readonly tick: number };
