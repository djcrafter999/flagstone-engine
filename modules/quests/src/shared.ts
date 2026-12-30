import { type EntityId, ref, scriptRef } from '@flagstone-engine/schema';
import { defineComponent, defineEvent, defineIntent, defineModule } from '@flagstone-engine/sim';
import { z } from 'zod';

const count = (what: string) => z.number().int().min(1).default(1).describe(what);
const text = z.string().min(1).optional().describe('Shown in the log instead of the generated line.');
const flagName = z.string().regex(/^[a-z][a-z0-9_.:-]*$/, 'Use lowercase letters, digits, _ . : and -.');

/** One thing to do. Each kind is an object with its key: `{ "kill": "game:rat", "count": 3 }`. */
export const ObjectiveSchema = z.union([
  z.strictObject({
    /** NPC content ID; every player who damaged it gets the kill. */
    kill: ref('npcs', 'NPC content ID; every player who damaged it gets the kill.'),
    count: count('How many.'),
    text,
  }),
  z.strictObject({
    /** Item content ID, counted in the bag (needs inventory). */
    collect: ref('items', 'Item content ID, counted in the bag (needs inventory).'),
    count: count('How many.'),
    /** Whether the items are taken when the stage ends (on turn-in for the last stage). */
    take: z
      .boolean()
      .default(true)
      .describe('Whether the items are taken when the stage ends (on turn-in for the last stage).'),
    text,
  }),
  z.strictObject({
    /** NPC content ID to talk to (dialogue reports talks; scripts call `quests.progress`). */
    talk: ref('npcs', 'NPC content ID to talk to (dialogue reports talks; scripts call `quests.progress`).'),
    text,
  }),
  z.strictObject({
    /** A tile to stand on or near. */
    reach: z
      .strictObject({
        map: ref('maps'),
        x: z.number().int().min(0),
        y: z.number().int().min(0),
        floor: z.number().int().default(0),
        /** Tiles around the point that count. */
        radius: z.number().int().min(0).default(1).describe('Tiles around the point that count.'),
      })
      .describe('A tile to stand on or near.'),
    text,
  }),
  z.strictObject({
    /** A flag (flags module) reaching `count`. */
    flag: flagName.describe('A flag (flags module) reaching `count`.'),
    count: count('Value the flag must reach.'),
    text,
  }),
  z.strictObject({
    /** Anything a script decides: `quests.progress(entity, "custom", "<name>")` counts one. */
    custom: z
      .string()
      .min(1)
      .describe('Anything a script decides: `quests.progress(entity, "custom", "<name>")` counts one.'),
    count: count('How many.'),
    /** Log line; custom objectives have nothing to generate one from. */
    text: z.string().min(1).describe('Log line; custom objectives have nothing to generate one from.'),
  }),
]);
export type Objective = z.output<typeof ObjectiveSchema>;
/** The kinds of objective: the key an objective is written with. */
export type ObjectiveKind = 'kill' | 'collect' | 'talk' | 'reach' | 'flag' | 'custom';

/** One stage of a quest: a set of objectives. */
export const StageSchema = z.strictObject({
  /** What the log says about this stage. */
  text: z.string().optional().describe('What the log says about this stage.'),
  /** All of them complete the stage; then the next stage starts. */
  objectives: z.array(ObjectiveSchema).min(1).describe('All of them complete the stage; then the next stage starts.'),
});

/** What completing a quest gives. */
export const RewardsSchema = z.strictObject({
  xp: z.number().int().min(0).default(0).describe('XP (needs stats).'),
  currency: z.number().int().min(0).default(0).describe('Currency (needs inventory).'),
  /** Items; what does not fit in the bag goes on the ground, owned by the player. */
  items: z
    .array(z.strictObject({ item: ref('items'), count: z.number().int().min(1).default(1) }))
    .default([])
    .describe('Items; what does not fit in the bag goes on the ground, owned by the player.'),
  /** Flags set on completion (needs flags). */
  flags: z.record(flagName, z.number()).default({}).describe('Flags set on completion (needs flags).'),
});

/** `content/quests/<name>.json`. */
export const QuestSchema = z.strictObject({
  name: z.string().min(1).describe('Shown name.'),
  description: z.string().default('').describe('Shown in the log.'),
  /** Done in order; the quest is ready to turn in when the last stage's objectives are complete. */
  stages: z
    .array(StageSchema)
    .min(1)
    .describe("Done in order; the quest is ready to turn in when the last stage's objectives are complete."),
  /** What starting it needs. */
  requires: z
    .strictObject({
      level: z.number().int().min(1).optional().describe('Lowest level (needs stats).'),
      quests: z.array(ref('quests')).default([]).describe('Quests completed before.'),
      flags: z.array(flagName).default([]).describe('Flags that must be set (needs flags).'),
    })
    .prefault({})
    .describe('What starting it needs.'),
  rewards: RewardsSchema.prefault({}).describe('Given on completion.'),
  /** Completes (and rewards) as soon as it is ready, without a turn-in. */
  autoComplete: z
    .boolean()
    .default(false)
    .describe('Completes (and rewards) as soon as it is ready, without a turn-in.'),
  /** Can be started again after completion. */
  repeatable: z.boolean().default(false).describe('Can be started again after completion.'),
  /** Whether the tracker lists it while active: always, never, or only on these maps. The quest log always does. */
  tracker: z
    .union([z.boolean(), z.array(ref('maps')).min(1)])
    .default(true)
    .describe(
      'Whether the tracker lists it while active: always, never, or only on these maps. The quest log always does.',
    ),
  /** Script run with `{ entity, quest }` when started. */
  onStart: scriptRef('Script run with `{ entity, quest }` when started.').optional(),
  /** Script run with `{ entity, quest }` when completed, after the rewards. */
  onComplete: scriptRef('Script run with `{ entity, quest }` when completed, after the rewards.').optional(),
});
export type Quest = z.output<typeof QuestSchema>;

/** The quests module's config: the second element of its `modules` entry. */
export const QuestsConfigSchema = z.strictObject({
  /** Most quests active at once. */
  maxActive: z.number().int().min(1).default(20).describe('Most quests active at once.'),
  /** How often reach objectives are checked. */
  reachCheckMs: z.number().int().min(50).default(500).describe('How often reach objectives are checked.'),
});
export type QuestsConfig = z.output<typeof QuestsConfigSchema>;

/** A started quest: the stage and the count of each of its objectives. */
const ActiveQuest = z.strictObject({ stage: z.number().int().min(0), progress: z.array(z.number().int().min(0)) });

/** The per-character quest log. Saved; sent to its owner. */
export const QuestLog = defineComponent({
  id: 'quests:log',
  schema: z.strictObject({
    active: z.record(z.string(), ActiveQuest),
    /** Completed quests and how often. */
    done: z.record(z.string(), z.number().int().min(1)).describe('Completed quests and how often.'),
  }),
  version: 1,
  persist: true,
  sync: 'owner',
});
/** The value of a character's quest log: active quests by ID, and the completed ones. */
export type QuestLogValue = z.output<typeof QuestLog.schema>;

/** A player gives up a quest. */
export const AbandonIntent = defineIntent({
  name: 'quests:abandon',
  schema: z.strictObject({ quest: z.string().min(1).max(128) }),
});

const QuestEvent = z.strictObject({ entity: z.number(), quest: z.string() });
/** A player started a quest. */
export const QuestStarted = defineEvent({ name: 'quests:started', schema: QuestEvent, broadcast: true });
/**
 * A counted objective moved to `current` of `needed`. `stage` and `objective` are indexes.
 * Objectives read live (`collect`, `flag`) don't emit it.
 */
export const QuestProgressed = defineEvent({
  name: 'quests:progressed',
  schema: z.strictObject({
    entity: z.number(),
    quest: z.string(),
    stage: z.number(),
    objective: z.number(),
    current: z.number(),
    needed: z.number(),
  }),
  broadcast: true,
});
/** A player finished a stage that is not the quest's last. `stage` is its index. */
export const QuestStageDone = defineEvent({
  name: 'quests:stageDone',
  schema: z.strictObject({ entity: z.number(), quest: z.string(), stage: z.number() }),
  broadcast: false,
});
/** Every objective is complete: the quest can be turned in. */
export const QuestReady = defineEvent({ name: 'quests:ready', schema: QuestEvent, broadcast: true });
/** A player completed a quest. Emitted after its rewards are given. */
export const QuestCompleted = defineEvent({ name: 'quests:completed', schema: QuestEvent, broadcast: true });
/** A player gave up a quest. */
export const QuestAbandoned = defineEvent({ name: 'quests:abandoned', schema: QuestEvent, broadcast: false });

/** The quests module's definition, shared by its server and browser parts. */
export const questsModule = defineModule({
  id: 'quests',
  version: '0.1.0',
  optionalDependsOn: ['stats', 'inventory', 'npc', 'flags'],
  configSchema: QuestsConfigSchema,
  components: { QuestLog },
  contentTypes: { quests: QuestSchema },
  intents: { AbandonIntent },
  events: { QuestStarted, QuestProgressed, QuestStageDone, QuestReady, QuestCompleted, QuestAbandoned },
});

/** Where a character is with a quest. `ready`: every objective done, waiting for the turn-in. */
export type QuestState = 'none' | 'active' | 'ready' | 'done';

/** One objective as the log shows it. */
export interface ObjectiveView {
  readonly text: string;
  readonly current: number;
  readonly needed: number;
  readonly done: boolean;
}

/** A refusal: `{ ok: false, code }` with codes such as `unknown_quest`, `active`, `done`, `level`, `requires`, `not_ready`, `too_many`. */
export type QuestResult = { readonly ok: true } | { readonly ok: false; readonly code: string };

/** The quests module's public server API: `ctx.use('quests')`. */
export interface QuestsApi {
  readonly config: QuestsConfig;
  quest(id: string): Quest | undefined;
  state(entity: EntityId, quest: string): QuestState;
  /** Whether the character could start it now (`ok`) or why not. */
  canStart(entity: EntityId, quest: string): QuestResult;
  start(entity: EntityId, quest: string): QuestResult;
  /** Turns a ready quest in: takes collected items, gives the rewards. */
  complete(entity: EntityId, quest: string): QuestResult;
  abandon(entity: EntityId, quest: string): QuestResult;
  /**
   * Counts progress on active objectives of the current stage: `kill` and
   * `talk` take an NPC content ID, `custom` its name. The module counts
   * kills, items, places and flags itself; dialogue reports talks.
   */
  progress(entity: EntityId, kind: 'kill' | 'talk' | 'custom', target: string, by?: number): void;
  /** The current stage's objectives of an active quest (empty when not active). */
  objectives(entity: EntityId, quest: string): readonly ObjectiveView[];
  /** Active quest IDs and completed ones with their counts. */
  log(entity: EntityId): { readonly active: readonly string[]; readonly done: Readonly<Record<string, number>> };
}

declare module '@flagstone-engine/sim' {
  interface ModuleApis {
    quests: QuestsApi;
  }
}

/** The log line of an objective. */
export function objectiveText(o: Objective, names: { npc(id: string): string; item(id: string): string }): string {
  if (o.text !== undefined) return o.text;
  if ('kill' in o) return `Kill ${names.npc(o.kill)}`;
  if ('collect' in o) return `Collect ${names.item(o.collect)}`;
  if ('talk' in o) return `Talk to ${names.npc(o.talk)}`;
  if ('reach' in o) return `Go to ${o.reach.x}, ${o.reach.y}`;
  if ('flag' in o) return o.flag;
  return o.custom;
}

/** How many an objective needs. */
export const objectiveNeeded = (o: Objective): number => ('count' in o ? o.count : 1);
