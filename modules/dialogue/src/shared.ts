import { type EntityId, ref, scriptRef } from '@flagstone-engine/schema';
import { defineComponent, defineEvent, defineIntent, defineModule, type MapInstance } from '@flagstone-engine/sim';
import { z } from 'zod';

const NODE_ID = /^[a-z0-9_]+$/;
const nodeId = z.string().regex(NODE_ID, 'Node IDs use lowercase letters, digits and _.');
const flagName = z.string().regex(/^[a-z][a-z0-9_.:-]*$/, 'Use lowercase letters, digits, _ . : and -.');
/** `not: true` on any condition turns it around. */
const not = z.boolean().default(false).describe('True turns the condition around.');

/**
 * A condition: an object with one key naming its kind. A list of
 * conditions means all of them.
 */
export const ConditionSchema = z.union([
  z.strictObject({
    /** A flag (flags module): set (no `is`/`min`), equal to `is`, or at least `min`. */
    flag: flagName.describe('A flag (flags module): set (no `is`/`min`), equal to `is`, or at least `min`.'),
    is: z.number().optional(),
    min: z.number().optional(),
    not,
  }),
  z.strictObject({
    /** Has at least `count` of an item in the bag (inventory). */
    item: ref('items', 'Has at least `count` of an item in the bag (inventory).'),
    count: z.number().int().min(1).default(1),
    not,
  }),
  z.strictObject({
    /** Has at least this much currency (inventory). */
    currency: z.number().int().min(0).describe('Has at least this much currency (inventory).'),
    not,
  }),
  z.strictObject({
    /** A quest's state (quests): `none`, `active` (not finished), `ready` (to turn in), `done`. */
    quest: ref('quests', 'A quest (quests module).'),
    is: z
      .union([z.enum(['none', 'active', 'ready', 'done']), z.array(z.enum(['none', 'active', 'ready', 'done'])).min(1)])
      .describe('`none`, `active` (not finished), `ready` (to turn in), `done`, or a list of them.'),
    not,
  }),
  z.strictObject({
    /** The quest could be started now (prerequisites met, not active, not done unless repeatable). */
    canStart: ref('quests', 'The quest could be started now (prerequisites met, not active or done).'),
    not,
  }),
  z.strictObject({
    /** At least this level (stats). */
    level: z.number().int().min(1).describe('At least this level (stats).'),
    not,
  }),
  z.strictObject({
    /** A script that returns true or false; it gets `{ player, speaker, dialogue, args }`. */
    script: scriptRef('A script that returns true or false; it gets `{ player, speaker, dialogue, args }`.'),
    args: z.record(z.string(), z.unknown()).default({}),
    not,
  }),
  z.strictObject({
    /** A condition another module or the game registered with `dialogue.condition(name, check)`. */
    check: z
      .string()
      .min(1)
      .describe('A condition another module or the game registered with `dialogue.condition(name, check)`.'),
    args: z.record(z.string(), z.unknown()).default({}),
    not,
  }),
]);
export type Condition = z.output<typeof ConditionSchema>;

/** An action: an object with one key naming its kind. Lists run in order. */
export const ActionSchema = z.union([
  z.strictObject({
    /** Sets a flag (flags module) to `value` (default 1; 0 clears it). */
    setFlag: flagName.describe('Sets a flag (flags module) to `value` (default 1; 0 clears it).'),
    value: z.number().default(1),
  }),
  z.strictObject({
    /** Adds `by` (default 1) to a flag counter. */
    addFlag: flagName.describe('Adds `by` (default 1) to a flag counter.'),
    by: z.number().default(1),
  }),
  z.strictObject({
    /** Gives items (inventory); what does not fit goes on the ground, owned by the player. */
    give: ref('items', 'Gives items (inventory); what does not fit goes on the ground, owned by the player.'),
    count: z.number().int().min(1).default(1),
  }),
  z.strictObject({
    /** Takes items if the bag has them all. */
    take: ref('items', 'Takes items if the bag has them all.'),
    count: z.number().int().min(1).default(1),
  }),
  z.strictObject({
    /** Gives (positive) or takes (negative) currency. */
    currency: z.number().int().describe('Gives (positive) or takes (negative) currency.'),
  }),
  z.strictObject({ xp: z.number().int().min(1).describe('Gives XP (stats).') }),
  z.strictObject({ startQuest: ref('quests', 'Starts a quest (quests module).') }),
  z.strictObject({ completeQuest: ref('quests', 'Turns in a ready quest: takes items, gives rewards.') }),
  z.strictObject({
    /** Ends the conversation and opens a shop (shops module), with the speaker as shopkeeper. */
    openShop: ref('shops', 'Ends the conversation and opens a shop (shops module), with the speaker as shopkeeper.'),
  }),
  z.strictObject({
    /** Runs a script with `{ player, speaker, dialogue, args }`. */
    script: scriptRef('Runs a script with `{ player, speaker, dialogue, args }`.'),
    args: z.record(z.string(), z.unknown()).default({}),
  }),
  z.strictObject({
    /** An action another module or the game registered with `dialogue.action(name, run)`. */
    run: z
      .string()
      .min(1)
      .describe('An action another module or the game registered with `dialogue.action(name, run)`.'),
    args: z.record(z.string(), z.unknown()).default({}),
  }),
]);
export type Action = z.output<typeof ActionSchema>;

/** Where to go: a node ID, or the first entry whose conditions hold. */
export const GotoSchema = z.union([
  nodeId,
  z
    .array(z.strictObject({ if: z.array(ConditionSchema).default([]), to: nodeId }))
    .min(1)
    .describe('The first entry whose `if` holds; one with no `if` is the fallback.'),
]);
export type Goto = z.output<typeof GotoSchema>;

/** One answer the player can give at a node. */
export const ChoiceSchema = z.strictObject({
  /** What the player says. */
  text: z.string().min(1).describe('What the player says.'),
  /** Shown only when these hold. */
  if: z.array(ConditionSchema).default([]).describe('Shown only when these hold.'),
  /** Run when chosen, before moving on. */
  do: z.array(ActionSchema).default([]).describe('Run when chosen, before moving on.'),
  /** The next node; absent ends the conversation. */
  to: GotoSchema.optional().describe('The next node; absent ends the conversation.'),
});

/** One step of a dialogue: what the speaker says, and the answers. */
export const NodeSchema = z.strictObject({
  /** What the speaker says. `{player}` is the player's name, `{speaker}` the speaker's. */
  text: z
    .string()
    .min(1)
    .describe("What the speaker says. `{player}` is the player's name, `{speaker}` the speaker's."),
  /** Run when the conversation reaches this node. */
  do: z.array(ActionSchema).default([]).describe('Run when the conversation reaches this node.'),
  /** Answers; with none, the player gets one "Continue" (with `next`) or "Goodbye". */
  choices: z
    .array(ChoiceSchema)
    .default([])
    .describe('Answers; with none, the player gets one "Continue" (with `next`) or "Goodbye".'),
  /** Where "Continue" leads when the node has no choices. */
  next: GotoSchema.optional().describe('Where "Continue" leads when the node has no choices.'),
});

/** `content/dialogues/<name>.json`. */
export const DialogueSchema = z
  .strictObject({
    /** The NPC that speaks it: talking to that NPC opens this dialogue. */
    npc: ref('npcs', 'The NPC that speaks it: talking to that NPC opens this dialogue.').optional(),
    /** Speaker name shown in the window (default: the NPC's or entity's name). */
    speaker: z.string().optional().describe("Speaker name shown in the window (default: the NPC's or entity's name)."),
    /** The first node: a node ID or conditional entries (`[{ "if": [...], "to": "thanks" }, { "to": "hello" }]`). */
    start: GotoSchema.describe(
      'The first node: a node ID or conditional entries (`[{ "if": [...], "to": "thanks" }, { "to": "hello" }]`).',
    ),
    nodes: z.record(nodeId, NodeSchema).describe('The nodes by ID.'),
  })
  .superRefine((d, ctx) => {
    const check = (g: Goto | undefined, path: (string | number)[]): void => {
      if (g === undefined) return;
      const list =
        typeof g === 'string' ? [{ to: g, at: path }] : g.map((e, i) => ({ to: e.to, at: [...path, i, 'to'] }));
      for (const { to, at } of list)
        if (!(to in d.nodes))
          ctx.addIssue({
            code: 'custom',
            path: at,
            message: `No node '${to}' in this dialogue (nodes: ${Object.keys(d.nodes).join(', ')}).`,
          });
    };
    check(d.start, ['start']);
    for (const [id, node] of Object.entries(d.nodes)) {
      check(node.next, ['nodes', id, 'next']);
      node.choices.forEach((c, i) => {
        check(c.to, ['nodes', id, 'choices', i, 'to']);
      });
    }
  });
export type Dialogue = z.output<typeof DialogueSchema>;

/** The dialogue module's config: the second element of its `modules` entry. */
export const DialogueConfigSchema = z.strictObject({
  /** How far (tiles, any direction) a player may be from the speaker to talk. */
  range: z
    .number()
    .int()
    .min(1)
    .default(2)
    .describe('How far (tiles, any direction) a player may be from the speaker to talk.'),
  /** Text of the single answer of a node with `next` and no choices. */
  continueText: z
    .string()
    .default('Continue')
    .describe('Text of the single answer of a node with `next` and no choices.'),
  /** Text of the single answer of a node that ends the conversation. */
  endText: z.string().default('Goodbye').describe('Text of the single answer of a node that ends the conversation.'),
  /** Steps through nodes without choices before giving up (catches loops of `next`). */
  maxSteps: z.number().int().min(1).default(50).describe('Nodes entered in one step at most (catches loops).'),
});
export type DialogueConfig = z.output<typeof DialogueConfigSchema>;

/** Marks an entity that has something to say (clients show it and talk on click). */
export const Talkable = defineComponent({
  id: 'dialogue:talkable',
  /** null: nothing to say (any more). */
  schema: z.strictObject({ dialogue: z.string().nullable() }),
  version: 1,
  persist: false,
  sync: 'observers',
});

const OpenDialogueSchema = z.strictObject({
  dialogue: z.string(),
  node: z.string(),
  /** The speaking entity (null for a dialogue a script opened without one). */
  speaker: z.number().nullable().describe('The speaking entity (null for a dialogue a script opened without one).'),
  name: z.string(),
  text: z.string(),
  choices: z.array(z.string()),
  /** Goes up each time a node is shown, also the same one again; an answer names it. */
  turn: z.number().int().describe('Goes up each time a node is shown, also the same one again; an answer names it.'),
});
/** What the dialogue window shows: the speaker, the text and the answers that can be chosen now. */
export type OpenDialogueValue = z.output<typeof OpenDialogueSchema>;

/** The conversation a player is in: what the window shows (null: none). Sent to its owner. */
export const OpenDialogue = defineComponent({
  id: 'dialogue:open',
  schema: OpenDialogueSchema.nullable(),
  version: 1,
  persist: false,
  sync: 'owner',
});

/** Talk to an entity that has a dialogue. */
export const TalkIntent = defineIntent({ name: 'dialogue:talk', schema: z.strictObject({ entity: z.number().int() }) });
/**
 * Pick one of the shown answers (index into `choices`). With the `turn` of
 * the `OpenDialogue` it answers, a late click is refused (`not_shown`)
 * instead of answering whatever is shown by then.
 */
export const ChooseIntent = defineIntent({
  name: 'dialogue:choose',
  schema: z.strictObject({ choice: z.number().int().min(0).max(63), turn: z.number().int().optional() }),
});
/** Leave the conversation. */
export const CloseIntent = defineIntent({ name: 'dialogue:close', schema: z.strictObject({}) });

/** A player started a conversation. `npc` is the speaker's NPC content ID, null if it is not an NPC. */
export const DialogueStarted = defineEvent({
  name: 'dialogue:started',
  schema: z.strictObject({
    player: z.number(),
    dialogue: z.string(),
    speaker: z.number().nullable(),
    npc: z.string().nullable(),
  }),
  broadcast: false,
});
/**
 * A player gave an answer: `choice` is its text, `node` where it was given. Emitted before its
 * actions run.
 */
export const DialogueChose = defineEvent({
  name: 'dialogue:chose',
  schema: z.strictObject({ player: z.number(), dialogue: z.string(), node: z.string(), choice: z.string() }),
  broadcast: false,
});
/** A player's conversation ended. */
export const DialogueEnded = defineEvent({
  name: 'dialogue:ended',
  schema: z.strictObject({ player: z.number(), dialogue: z.string() }),
  broadcast: false,
});

/** The dialogue module's definition, shared by its server and browser parts. */
export const dialogueModule = defineModule({
  id: 'dialogue',
  version: '0.1.0',
  optionalDependsOn: ['npc', 'flags', 'quests', 'inventory', 'stats', 'shops'],
  configSchema: DialogueConfigSchema,
  components: { Talkable, OpenDialogue },
  contentTypes: { dialogues: DialogueSchema },
  serverOnlyContent: ['dialogues'],
  intents: { TalkIntent, ChooseIntent, CloseIntent },
  events: { DialogueStarted, DialogueChose, DialogueEnded },
});

/** Who is talking: passed to registered conditions and actions, and to scripts. */
export interface DialogueScope {
  readonly instance: MapInstance;
  readonly player: EntityId;
  readonly speaker: EntityId | null;
  readonly dialogue: string;
  readonly args: Readonly<Record<string, unknown>>;
}

/** The dialogue module's public server API: `ctx.use('dialogue')`. */
export interface DialogueApi {
  readonly config: DialogueConfig;
  dialogue(id: string): Dialogue | undefined;
  /** Opens a dialogue for a player (closing any other), with or without a speaking entity. */
  open(player: EntityId, dialogue: string, speaker?: EntityId | null): { ok: true } | { ok: false; code: string };
  /** Talks to an entity as a player would (range and talkable checks); `ok` when a dialogue opened. */
  talk(player: EntityId, speaker: EntityId): { ok: true } | { ok: false; code: string };
  /**
   * Picks an answer as the player would. With `turn` (from `current`) it is
   * refused with `not_shown` once something else is shown.
   */
  choose(player: EntityId, choice: number, turn?: number): { ok: true } | { ok: false; code: string };
  close(player: EntityId): void;
  /** What the player sees now, or undefined when not talking. */
  current(player: EntityId): OpenDialogueValue | undefined;
  /** Gives an entity a dialogue (talking to it opens it); null takes it away. NPCs named by a dialogue get it on spawn. */
  attach(entity: EntityId, dialogue: string | null): void;
  /** Registers a condition for `{ "check": name, "args": {...} }`. */
  condition(name: string, check: (scope: DialogueScope) => boolean): void;
  /** Registers an action for `{ "run": name, "args": {...} }`. */
  action(name: string, run: (scope: DialogueScope) => void): void;
}

declare module '@flagstone-engine/sim' {
  interface ModuleApis {
    dialogue: DialogueApi;
  }
}
