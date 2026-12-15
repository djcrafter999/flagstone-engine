import { combat } from '@flagstone-engine/combat';
import { inventory } from '@flagstone-engine/inventory';
import { Bag, GroundItem } from '@flagstone-engine/inventory/shared';
import type { SaveBatch, SavedComponents, Storage } from '@flagstone-engine/server';
import { stats } from '@flagstone-engine/stats';
import { asciiGame, type GameFolderSpec } from '@flagstone-engine/testkit';
import { trade } from '@flagstone-engine/trade';

/** The crash test's game: one room that keeps what lies on its floor, two players, gems and coins. */
export const TICK_RATE = 20;
export const SAVE_INTERVAL_MS = 1000;
export const SAVE_TICKS = (SAVE_INTERVAL_MS / 1000) * TICK_RATE;
export const PLAYERS = ['ada', 'bob'] as const;
export const GEM = 'test:gem';
/** What each player starts with; the totals never change, whatever is lost. */
export const START_GEMS = 10;
export const START_COINS = 100;

export function crashGame(): GameFolderSpec {
  return asciiGame(['############', '#..........#', '#..........#', '#..........#', '############'], {
    persistence: { entities: true },
    config: {
      tickRate: TICK_RATE,
      modules: [
        [stats, {}],
        [inventory, { decayMs: 24 * 3_600_000 }],
        [combat, {}],
        [trade, {}],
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

/** Characters by name and gems on the ground by `<map>/<instance>`. */
export interface WorldState {
  readonly characters: Readonly<Record<string, CharacterState>>;
  readonly ground: Readonly<Record<string, number>>;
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

/** What a save batch writes, in the same terms. */
export function batchState(batch: SaveBatch, storage: Storage): WorldState {
  const characters: Record<string, CharacterState> = {};
  for (const c of batch.characters ?? []) {
    const name = storage.characterById(c.id)?.name ?? `#${c.id}`;
    characters[name] = characterState(c, savedBag(c.components));
  }
  const ground: Record<string, number> = {};
  for (const i of batch.instances ?? [])
    if (i.entities !== undefined) ground[`${i.mapId}/${i.instance}`] = groundGems(i.entities);
  return { characters, ground };
}

/** What the database holds. */
export function storedState(storage: Storage): WorldState {
  const characters: Record<string, CharacterState> = {};
  for (const name of PLAYERS) {
    const c = storage.characterByName(name);
    if (c !== undefined) characters[name] = characterState(c, savedBag(c.components));
  }
  const ground: Record<string, number> = {};
  for (const i of storage.listInstances()) {
    const record = storage.loadInstance(i.mapId, i.instance);
    ground[`${i.mapId}/${i.instance}`] = groundGems(record?.entities ?? []);
  }
  return { characters, ground };
}

/** The state without empty ground records, which a database may or may not have yet. */
export function normalized(state: WorldState): WorldState {
  return {
    characters: state.characters,
    ground: Object.fromEntries(Object.entries(state.ground).filter(([, n]) => n > 0)),
  };
}

/** A state with the records of a later save written over it. */
export function applySave(state: WorldState, save: WorldState): WorldState {
  return {
    characters: { ...state.characters, ...save.characters },
    ground: { ...state.ground, ...save.ground },
  };
}

export function totals(state: WorldState): { gems: number; coins: number } {
  const chars = Object.values(state.characters);
  return {
    gems: chars.reduce((n, c) => n + c.gems, 0) + Object.values(state.ground).reduce((n, g) => n + g, 0),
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
