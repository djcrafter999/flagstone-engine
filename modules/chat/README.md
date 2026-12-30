# chat

Chat channels (local, global, whisper, system), a channel registry for
other modules, slash commands through the shared command registry, mutes,
flood and length limits, a word filter hook, and a chat window with tabs.
No dependencies.

```ts
import { chat } from '@flagstone-engine/chat';

modules: [[chat, { localRange: 12 }]]
```

Definitions come from `@flagstone-engine/chat/shared`.

## Config

| Field | Default | Meaning |
|-------|---------|---------|
| `maxLength` | 200 | Longest line; longer ones are rejected (`too_long`). |
| `localRange` | 12 | Local lines reach players on the same floor this many tiles away. |
| `global` | true | Whether the `global` channel exists. |
| `whisper` | true | Whether the `whisper` channel exists. |
| `flood` | `{ messages: 5, perMs: 5000 }` | More lines than this are rejected (`flood`). |
| `blockedWords` | `[]` | Whole words replaced with asterisks, any case. |

## Sending

Intent `chat:say` `{ channel, text, to? }` (`to`: whisper target). Rejects:
`no_such_channel`, `read_only`, `muted`, `empty`, `too_long`, `flood`,
`filtered`, `no_such_player`, or a module channel's own code. Lines arrive
as the event `chat:line` `{ channel, from, entity, text, to? }`, only at the
clients that should read them. The `system` channel is server-only.

Bots: `bot.say(text, channel?, to?)` and `bot.heard()`.

## Chat window

Bottom left, with tabs All, Local, Global and Whisper. Enter starts typing,
Enter sends, Escape stops; `/` starts a command. Plain lines go to the open
tab's channel (All: local). Local lines also float over the speaker, in up to
6 lines of 40 characters. A channel that the config turns off (`global`,
`whisper`) has no tab, and its words below are free for a module's channel.

| Line | Does |
|------|------|
| `/l`, `/s`, `/say <text>` | Local. |
| `/g <text>` | Global. |
| `/w`, `/t`, `/whisper`, `/tell <name> <text>` | Whisper. |
| `/r <text>` | Answers the last whisper. |
| `/p <text>`, `/gu <text>` | Party and guild, with those modules. |
| `/<anything else>` | Runs as a command line (`/help` lists those your role may run). |

A module gives players a short command with `aliases` (`/plan` for
`loop:plan`). The words above come first: an alias with one of those names
works for bots and the console but not from the chat window.

## API (`ctx.use('chat')`)

- `channel({ id, label, writable?, audience(instance, sender, to) })`: adds a
  channel; `audience` returns entity IDs, `'all'`, or `{ reject: code }`.
- `say(instance, sender, channel, text, to?)`: as if the player sent it.
- `system(text, to)`: a system line to entities or `'all'`.
- `mute(name, ms)`, `unmute(name)`, `muted(name)`: by account or character
  name; mutes survive restarts.
- `filter((text, sender, channel) => string | null)`: change or drop lines.

## Commands

`chat:mute <player> <minutes> [reason...]` and `chat:unmute <player>`
(moderator), `chat:announce <text...>` (admin).
