# quests

Quests as content: stages of objectives (kill, collect, talk, reach, flag,
custom), prerequisites, rewards, and a per-character quest log that is
saved with the character. Optional dependencies: **stats** (XP rewards,
level requirements), **inventory** (collect objectives, item and currency
rewards), **npc** (kill objectives, names in the log), **flags** (flag
objectives, requirements and rewards). Quests are started and turned in by
the **dialogue** module's `startQuest` / `completeQuest` actions, by
scripts, or by admin commands; players cannot start a quest themselves.

```ts
import { quests } from '@flagstone-engine/quests';

modules: [[stats, {}], [flags, {}], [inventory, {}], [combat, {}], [npc, {}], [quests, {}], [dialogue, {}]]
```

Definitions come from `@flagstone-engine/quests/shared`.

## Content

`content/quests/<name>.json`:

```json
{
  "name": "A Rat Problem",
  "description": "Mayor Hilde wants the meadow rats thinned out.",
  "stages": [
    { "text": "Hunt rats.", "objectives": [{ "kill": "starter:rat", "count": 2 }] },
    { "text": "Bring two tails.", "objectives": [{ "collect": "starter:rat_tail", "count": 2 }] }
  ],
  "requires": { "level": 1, "quests": [], "flags": [] },
  "rewards": { "xp": 40, "currency": 15, "items": [{ "item": "starter:potion", "count": 2 }], "flags": {} },
  "autoComplete": false,
  "repeatable": false,
  "tracker": true
}
```

Stages run in order: when every objective of a stage is complete the next
stage starts. When the last stage's objectives are complete the quest is
**ready**; turning it in (`completeQuest`) takes the collected items and
gives the rewards. With `autoComplete` it completes as soon as it is ready.

| Objective | Fields | Counts |
|-----------|--------|--------|
| `kill` | NPC ID, `count` | Each death of that NPC, for every player who damaged it. |
| `collect` | item ID, `count`, `take` (true) | Items in the bag, read live (dropping them undoes it). `take`: removed when the stage ends. |
| `talk` | NPC ID | A talk with that NPC (dialogue reports it; scripts call `progress`). |
| `reach` | `{ map, x, y, floor, radius }` | Standing within `radius` tiles of the point. |
| `flag` | flag name, `count` | The flag's value (flags module), read live. |
| `custom` | name, `count`, `text` | `quests.progress(entity, 'custom', name)` from a script. |

Every objective takes `text` to replace the generated log line ("Kill
Rat"). `tracker` says when the tracker on the screen lists the active quest:
`true` (default) always, `false` never, or a list of maps such as
`["mygame:cave"]` only there. The quest log always has it. `onStart` and `onComplete` name scripts run with `{ entity, quest }`.

## States

`none` (never started, or abandoned), `active`, `ready` (every objective
of the last stage complete), `done` (completed at least once).

## Config

| Field | Default | Meaning |
|-------|---------|---------|
| `maxActive` | 20 | Most quests active at once. |
| `reachCheckMs` | 500 | How often reach objectives are checked. |

## API (`ctx.use('quests')`)

```ts
interface QuestsApi {
  quest(id): Quest | undefined;
  state(entity, quest): 'none' | 'active' | 'ready' | 'done';
  canStart(entity, quest): { ok: true } | { ok: false; code };  // unknown_quest, active, done, too_many, level, requires
  start(entity, quest): QuestResult;
  complete(entity, quest): QuestResult;                          // not_active, not_ready
  abandon(entity, quest): QuestResult;
  progress(entity, 'kill' | 'talk' | 'custom', target, by = 1): void;
  objectives(entity, quest): { text, current, needed, done }[];
  log(entity): { active: string[]; done: Record<string, number> };
}
```

## Components, intents and events

- `quests:log` `{ active: { [quest]: { stage, progress } }, done: { [quest]: times } }`:
  saved (version 1), sent to the owner.
- Intent `quests:abandon` `{ quest }`.
- Events `quests:started`, `quests:progressed` `{ entity, quest, stage,
  objective, current, needed }`, `quests:stageDone`, `quests:ready`,
  `quests:completed`, `quests:abandoned`.

## UI

A tracker (top right) with the active quests' current objectives (see
`tracker` above), and the
quest log (`L`) with descriptions, an Abandon button and completed quests.

## Admin commands

- `quests:show <player>` (moderator)
- `quests:start|complete|reset <player> <quest>` (admin)
