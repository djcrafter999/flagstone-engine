import { type ContentFinding, type EntityId, ref, scriptRef } from '@flagstone-engine/schema';
import { defineComponent, defineEvent, defineModule, type MapInstance } from '@flagstone-engine/sim';
import { z } from 'zod';

const point = z.strictObject({ x: z.number().int().min(0), y: z.number().int().min(0) });

/** How an NPC behaves: small states combined (05-modules.md). */
export const BehaviourSchema = z.strictObject({
  /** Attacks hostile players that come this close (0: only fights back). */
  aggroRadius: z
    .number()
    .int()
    .min(0)
    .default(0)
    .describe('Attacks hostile players that come this close (0: only fights back).'),
  /** Walks to random tiles this far from home while idle (0: stands still). */
  wander: z
    .number()
    .int()
    .min(0)
    .default(0)
    .describe('Walks to random tiles this far from home while idle (0: stands still).'),
  /** Chance per think to start a wander walk (0..1). */
  wanderChance: z.number().min(0).max(1).default(0.2).describe('Chance per think to start a wander walk (0..1).'),
  /** Walks these points in order while idle (instead of wandering). */
  patrol: z.array(point).default([]).describe('Walks these points in order while idle (instead of wandering).'),
  /** Gives up a chase this far from home, walks back and heals. */
  leash: z.number().int().min(1).default(10).describe('Gives up a chase this far from home, walks back and heals.'),
  /** Runs away below this share of health (0: never). */
  fleeAt: z.number().min(0).max(1).default(0).describe('Runs away below this share of health (0: never).'),
  /** Whether it fights back when attacked (needs combat). */
  fightsBack: z.boolean().default(true).describe('Whether it fights back when attacked (needs combat).'),
});
export type Behaviour = z.output<typeof BehaviourSchema>;

/** `content/npcs/<name>.json`. */
export const NpcSchema = z.strictObject({
  /** Shown name. */
  name: z.string().min(1).describe('Shown name.'),
  /** Sprite content ID; needs idle and walk animations. */
  sprite: ref('sprites', 'Sprite content ID; needs idle and walk animations.'),
  /** Tile walk time. */
  speedMs: z.number().int().min(50).default(400).describe('Tile walk time.'),
  /** Faction name from the npc config's factions; decides who attacks whom. */
  faction: z
    .string()
    .default('monsters')
    .describe("Faction name from the npc config's factions; decides who attacks whom."),
  /** Whether players may attack it. */
  attackable: z.boolean().default(true).describe('Whether players may attack it.'),
  /** With stats. */
  level: z.number().int().min(1).default(1).describe('With stats.'),
  /** Attribute values (with stats). */
  attributes: z.record(z.string(), z.number()).optional().describe('Attribute values (with stats).'),
  /** Extra resource maxima, e.g. `{ "health": 40 }`; other names have no effect. */
  bonus: z
    .record(z.string(), z.number())
    .optional()
    .describe('Extra resource maxima, e.g. `{ "health": 40 }`; other names have no effect.'),
  /** XP each player who damaged it gets when it dies. */
  xp: z.number().int().min(0).default(0).describe('XP each player who damaged it gets when it dies.'),
  /** With combat: basic attack reach and speed. */
  attack: z
    .strictObject({ range: z.number().int().min(1).optional(), swingMs: z.number().int().min(100).optional() })
    .prefault({})
    .describe('With combat: basic attack reach and speed.'),
  /** With inventory: dropped when it dies, owned by those who damaged it. */
  loot: ref('loot_tables').optional().describe('With inventory: dropped when it dies, owned by those who damaged it.'),
  /** How long it stays after its death, instead of the config's `corpseMs`. */
  corpseMs: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe("How long it stays after its death, instead of the config's `corpseMs`."),
  /** How it acts: aggro, wander, patrol, leash, flee. */
  behaviour: BehaviourSchema.prefault({}).describe('How it acts: aggro, wander, patrol, leash, flee.'),
  /** Scripts: `{ npc }` on spawn, `{ npc, killer, attackers }` on death, `{ npc, state }` on every think. */
  onSpawn: scriptRef()
    .optional()
    .describe('Scripts: `{ npc }` on spawn, `{ npc, killer, attackers }` on death, `{ npc, state }` on every think.'),
  /** Script run on death with { npc, killer, attackers }. */
  onDeath: scriptRef().optional().describe('Script run on death with { npc, killer, attackers }.'),
  /** Script run after every think, in any state, with { npc, state }: the state the NPC chose. */
  onThink: scriptRef().optional().describe('Script run after every think with { npc, state }.'),
});
export type Npc = z.output<typeof NpcSchema>;

/** Placed `npc_spawner` props in `entities.json`. */
export const SpawnerSchema = z.strictObject({
  /** The npcs content ID to spawn. */
  npc: ref('npcs', 'The npcs content ID to spawn.'),
  /** How many NPCs the spawner keeps alive. */
  count: z.number().int().min(1).max(100).default(1).describe('How many NPCs the spawner keeps alive.'),
  /** Spawns within this many tiles of the spawner. */
  radius: z.number().int().min(0).max(32).default(0).describe('Spawns within this many tiles of the spawner.'),
  /** Time from a death until a replacement appears. */
  respawnMs: z.number().int().min(0).default(30_000).describe('Time from a death until a replacement appears.'),
  /** Whether dead NPCs are replaced; with false they stay gone until the map's copy or the server starts again. */
  respawn: z
    .boolean()
    .default(true)
    .describe(
      "Whether dead NPCs are replaced; with false they stay gone until the map's copy or the server starts again.",
    ),
});

/** The npc module's config: the second element of its `modules` entry. */
export const NpcConfigSchema = z.strictObject({
  /** Which factions each faction attacks; players are the faction `players`. */
  factions: z
    .record(z.string(), z.strictObject({ hostileTo: z.array(z.string()).default([]) }))
    .default({
      monsters: { hostileTo: ['players'] },
    })
    .describe('Which factions each faction attacks; players are the faction `players`.'),
  /** How often NPCs decide what to do. */
  thinkMs: z.number().int().min(50).default(500).describe('How often NPCs decide what to do.'),
  /** How long a dead NPC stays before it is removed, unless its content has a `corpseMs`. */
  corpseMs: z
    .number()
    .int()
    .min(0)
    .default(3000)
    .describe('How long a dead NPC stays before it is removed, unless its content has a `corpseMs`.'),
});
export type NpcConfig = z.output<typeof NpcConfigSchema>;

/** Marks an NPC, for everyone nearby: which NPC and whether it is hostile to players. */
export const NpcTag = defineComponent({
  id: 'npc:npc',
  schema: z.strictObject({ id: z.string(), hostile: z.boolean() }),
  version: 1,
  persist: false,
  sync: 'observers',
});

/** An NPC came into the world, from a spawner or `spawn`. `npc` is its content ID. */
export const NpcSpawned = defineEvent({
  name: 'npc:spawned',
  schema: z.strictObject({ entity: z.number(), npc: z.string() }),
  broadcast: false,
});
/**
 * An NPC died. `killer` dealt the last blow, if anyone; `attackers` is everyone who damaged it,
 * most damage first.
 */
export const NpcKilled = defineEvent({
  name: 'npc:killed',
  schema: z.strictObject({
    entity: z.number(),
    npc: z.string(),
    killer: z.number().nullable(),
    attackers: z.array(z.number()),
  }),
  broadcast: false,
});

/** What the check below reads of the stats module's config. */
const StatNames = z.object({ attributes: z.array(z.string()), resources: z.record(z.string(), z.unknown()) });

/** `attributes` and `bonus` name things the stats module's config defines; any other name is ignored. */
function unusedStats(value: unknown, statsConfig: unknown): ContentFinding[] {
  const npc = NpcSchema.safeParse(value);
  const stats = StatNames.safeParse(statsConfig);
  if (!npc.success || !stats.success) return [];
  const resources = Object.keys(stats.data.resources);
  const { attributes } = stats.data;
  const unknown = (given: Readonly<Record<string, number>> | undefined, known: readonly string[]): string[] =>
    Object.keys(given ?? {}).filter((name) => !known.includes(name));
  return [
    ...unknown(npc.data.bonus, resources).map((name) => ({
      path: `/bonus/${name}`,
      message: `bonus '${name}' has no effect: bonus raises the maximum of resources, and '${name}' is not one.`,
      fix: `Use a resource (${resources.join(', ')}). For a stronger NPC set level or attributes (${attributes.join(', ')}).`,
    })),
    ...unknown(npc.data.attributes, attributes).map((name) => ({
      path: `/attributes/${name}`,
      message: `attribute '${name}' has no effect: the stats module has no attribute of that name.`,
      fix: `Use one of its attributes (${attributes.join(', ')}), or add '${name}' to them in the stats config.`,
    })),
  ];
}

/** The npc module's definition, shared by its server and browser parts. */
export const npcModule = defineModule({
  id: 'npc',
  version: '0.1.0',
  optionalDependsOn: ['stats', 'combat', 'inventory'],
  configSchema: NpcConfigSchema,
  components: { NpcTag },
  contentTypes: { npcs: NpcSchema },
  contentChecks: { npcs: (npc, game) => unusedStats(npc, game.moduleConfig('stats')) },
  entityTypes: { npc_spawner: SpawnerSchema },
  events: { NpcSpawned, NpcKilled },
});

/** What an NPC is doing. `return` is walking home after a fight, `flee` running from its attacker. */
export type NpcState = 'idle' | 'wander' | 'patrol' | 'chase' | 'return' | 'flee' | 'dead';

/** Options of `spawn`; omitted values come from the NPC's content. */
export interface NpcSpawnOptions {
  /** With stats: its level, a whole number from 1 (at most the stats module's `maxLevel`). */
  readonly level?: number;
}

/** The npc module's public server API: `ctx.use('npc')`. */
export interface NpcApi {
  readonly config: NpcConfig;
  npc(id: string): Npc | undefined;
  /**
   * Spawns an NPC near a tile, at the level in its content or the one given;
   * null if there is no room.
   */
  spawn(
    instance: MapInstance,
    npc: string,
    at: { x: number; y: number; floor: number },
    options?: NpcSpawnOptions,
  ): EntityId | null;
  /** The NPC content ID of an entity, if it is an NPC. */
  npcOf(entity: EntityId): string | undefined;
  state(entity: EntityId): NpcState | undefined;
  /** Removes an NPC now (its spawner makes a new one later, unless it has `respawn: false`). */
  despawn(entity: EntityId): void;
  /** Whether faction `a` attacks faction `b`. */
  hostile(a: string, b: string): boolean;
  /** NPC entities alive in an instance. */
  list(instance: MapInstance): EntityId[];
  /**
   * Replaces who gets a killed NPC's XP and owns its loot (parties use
   * it). The default: every player who damaged it gets all the XP and
   * owns the loot.
   */
  rewards(rule: RewardRule): void;
}

/** A kill to reward: the players who damaged the NPC (most damage first) and its XP. */
export interface Kill {
  readonly instance: MapInstance;
  readonly npc: string;
  readonly at: { readonly x: number; readonly y: number; readonly floor: number };
  readonly players: readonly EntityId[];
  readonly xp: number;
}
/** XP per player, and the players who own the loot. */
export type RewardRule = (kill: Kill) => {
  readonly xp: readonly (readonly [EntityId, number])[];
  readonly owners: readonly EntityId[];
};

declare module '@flagstone-engine/sim' {
  interface ModuleApis {
    npc: NpcApi;
  }
}
