# dialogue

Conversations as data: a dialogue is a graph of nodes (what the speaker
says) and choices (what the player answers), with conditions that decide
what is shown and actions that change the world. Players talk to NPCs by
clicking them or pressing `E` next to them. Optional dependencies: **npc**
(talking to NPCs), **flags**, **quests**, **inventory** and **stats** (the
conditions and actions that use them).

```ts
import { dialogue } from '@flagstone-engine/dialogue';

modules: [/* npc, flags, quests, inventory, stats... */ [dialogue, {}]]
```

Definitions come from `@flagstone-engine/dialogue/shared`.

## Content

`content/dialogues/<name>.json`:

```json
{
  "npc": "starter:mayor",
  "start": [
    { "if": [{ "quest": "starter:rat_problem", "is": "ready" }], "to": "turn_in" },
    { "to": "hello" }
  ],
  "nodes": {
    "hello": {
      "text": "Welcome, {player}. I am {speaker}.",
      "choices": [
        { "text": "Any work?", "if": [{ "canStart": "starter:rat_problem" }],
          "do": [{ "startQuest": "starter:rat_problem" }], "to": "accepted" },
        { "text": "Bye." }
      ]
    },
    "accepted": { "text": "Bring me two tails.", "next": "hello" },
    "turn_in": {
      "text": "Are those tails?",
      "choices": [{ "text": "Here.", "do": [{ "completeQuest": "starter:rat_problem" }] }]
    }
  }
}
```

| Field | Meaning |
|-------|---------|
| `npc` | NPC content ID: talking to that NPC opens this dialogue. Without it, scripts open it (`dialogue.open`). |
| `speaker` | Name in the window (default: the NPC's name). |
| `start` | A node ID, or entries `{ if?, to }`: the first whose conditions hold. |
| `nodes.<id>.text` | What the speaker says; `{player}` and `{speaker}` are replaced. |
| `nodes.<id>.do` | Actions run when the node is reached. |
| `nodes.<id>.choices` | `{ text, if?, do?, to? }`: shown when `if` holds; `do` runs when chosen; no `to` ends. |
| `nodes.<id>.next` | With no choices: where "Continue" leads. Without `next` the player gets "Goodbye". |

A node whose choices are all hidden shows "Goodbye". `validate` reports a
`start`, `next` or `to` that names no node.

### Conditions

A list means all of them; `"not": true` on any condition turns it around.

| Condition | Holds when |
|-----------|------------|
| `{ "flag": "elder.met" }` | The flag is set; `"is": 3` equal; `"min": 2` at least. |
| `{ "item": "game:tail", "count": 2 }` | At least that many in the bag. |
| `{ "currency": 10 }` | At least that much currency. |
| `{ "quest": "game:q", "is": "active" }` | The quest's state: `none`, `active`, `ready`, `done` (or a list). |
| `{ "canStart": "game:q" }` | The quest could be started now. |
| `{ "level": 5 }` | At least that level. |
| `{ "script": "game:check", "args": {} }` | The script returns `true`; it gets `{ player, speaker, dialogue, args }`. |
| `{ "check": "name", "args": {} }` | A condition registered with `dialogue.condition(name, fn)`. |

### Actions

`{ "setFlag": f, "value": 1 }`, `{ "addFlag": f, "by": 1 }`, `{ "give": item,
"count": 1 }` (what does not fit goes on the ground), `{ "take": item,
"count": 1 }`, `{ "currency": n }` (negative takes), `{ "xp": n }`,
`{ "startQuest": q }`, `{ "completeQuest": q }`, `{ "script": id, "args":
{} }` (gets `{ player, speaker, dialogue, args }`), `{ "run": name, "args":
{} }` (registered with `dialogue.action(name, fn)`).

A condition or action whose module is not enabled is false / does nothing,
and the server log says so once.

## Config

| Field | Default | Meaning |
|-------|---------|---------|
| `range` | 2 | Tiles (any direction) from the speaker to talk; one more ends it. |
| `continueText` | `Continue` | The answer of a node with `next` and no choices. |
| `endText` | `Goodbye` | The answer of a node that ends the conversation. |
| `maxSteps` | 50 | Nodes entered in one step at most (catches loops). |

## API (`ctx.use('dialogue')`)

```ts
interface DialogueApi {
  dialogue(id): Dialogue | undefined;
  open(player, dialogue, speaker?): Result;   // unknown_dialogue
  talk(player, speaker): Result;              // no_target, nothing_to_say, too_far
  choose(player, choice, turn?): Result;      // not_talking, not_shown, no_such_choice, unavailable
  close(player): void;
  current(player): { dialogue, node, speaker, name, text, choices, turn } | undefined;
  attach(entity, dialogue | null): void;      // give any entity a dialogue
  condition(name, (scope) => boolean): void;
  action(name, (scope) => void): void;
}
```

In a scenario test: `bot.intent('dialogue:talk', { entity })`, then
`bot.self().get(OpenDialogue)` (from `@flagstone-engine/dialogue/shared`) holds
the text and answers, and `bot.intent('dialogue:choose', { choice: i })`
picks one. Talking to an NPC counts for quests' `talk` objectives before
the dialogue decides what to say.

## Components, intents and events

- `dialogue:talkable` `{ dialogue }` on entities that can be talked to
  (everyone nearby).
- `dialogue:open` (the open conversation, or null; sent to the owner).
- Intents `dialogue:talk` `{ entity }`, `dialogue:choose` `{ choice, turn? }`,
  `dialogue:close` `{}`. `turn` is the number in `dialogue:open`, which goes
  up each time a node is shown. Send it from your own panel: an answer to a
  node that is no longer shown is then refused (`not_shown`). Without it the
  answer goes to whatever is shown when it arrives.
- Events `dialogue:started` `{ player, dialogue, speaker, npc }`,
  `dialogue:chose` `{ player, dialogue, node, choice }`, `dialogue:ended`.

## UI

The dialogue window shows the speaker, the text and numbered answers.
Clicking an NPC with something to say talks to it (walking there first);
`E` talks to the nearest one in range.
