# flags

Saved per-character flags and counters: one small store that scripts,
dialogue conditions and quests use to remember what a character has done
("met the elder", "doors opened: 3"). No dependencies.

```ts
import { flags } from '@flagstone-engine/flags';

modules: [[flags, {}]]
```

Definitions come from `@flagstone-engine/flags/shared`.

A flag is a number saved with the character. `true` is 1; 0, `false` and
unset are the same thing, so a flag is removed when it becomes 0. Names
use lowercase letters, digits and `_ . : -`; prefix them with the game or
topic (`elder.met`, `mygame:doors_opened`).

## Config

| Field | Default | Meaning |
|-------|---------|---------|
| `maxFlags` | 1000 | Most flags one character may hold; setting more fails. |

## API (`ctx.use('flags')`)

```ts
interface FlagsApi {
  get(entity, flag): number;            // 0 when unset
  is(entity, flag): boolean;            // get() !== 0
  set(entity, flag, value = true): boolean;
  add(entity, flag, by = 1): number;    // the new value
  clear(entity, flag): void;
  all(entity, prefix?): Record<string, number>;
}
```

In a script:

```ts
import type {} from '@flagstone-engine/flags/shared';

export const visit = defineScript<{ entity: EntityId }>('mygame:visit', (ctx, { entity }) => {
  if (ctx.use('flags').add(entity, 'mygame:shrine_visits') === 3) { /* ... */ }
});
```

## Components and events

- `flags:flags` `{ values }`: saved, sent to the owner (the browser API
  `ctx.use('flags').get(flag)` reads it).
- `flags:changed` `{ entity, flag, value, previous }`.

## Admin commands

- `flags:show <player> [prefix]` (moderator)
- `flags:set <player> <flag> [value]` (admin; 0 clears)
