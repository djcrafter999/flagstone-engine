# 04 - Network protocol

## Transport

- WebSocket, one connection per session.
- Messages pass through a `Codec` interface. The connection picks one with
  `/ws?codec=bin` or `/ws?codec=json` (the default, when the query is
  missing). Both carry the same message objects (decision 0048):
  - `json`: one text frame per message, `JSON.stringify` of the object.
  - `bin`: one binary frame per message, MessagePack of the object, with
    per-connection key tables: the first time a map key (32 UTF-16 units
    or shorter) is written on a connection in one direction it is a
    string and gets the next index (up to 1,024 keys); later it is
    written as that integer. Each side keeps one table for what it
    writes and one for what it reads. Object values that are `undefined`
    are left out and non-finite numbers are `nil`, as in JSON.
  The browser client, the editor and bots use `bin`; `?codec=json` in the
  game page's URL switches the client to JSON for reading frames in the
  browser's devtools.
- Every message is `{t: <type>, ...fields}`. All types and field schemas
  live in `packages/protocol` and are the single source of truth for server,
  client and bots.
- `PROTOCOL_VERSION` is an integer, bumped on any incompatible change.

## Authentication (HTTP)

- `POST /auth/register {username, password}` -> `{token}` (if registration
  is open)
- `POST /auth/login {username, password}` -> `{token}`
- `POST /auth/logout` with `Authorization: Bearer <token>` ends that session.
- The token is an opaque random session ID stored server-side with an expiry
  (`server.sessionDays`, default 30); the database keeps only its SHA-256.
- Usernames are 3-20 letters, digits or underscores, unique without regard
  to case; passwords are 8-128 characters. Bodies are at most 4 KB.
- Errors are `{error, message, retryAfterMs?}` with stable codes and HTTP
  statuses: `bad_request` 400, `bad_credentials` 401 (also for an unknown
  name), `banned` 403, `registration_closed` 403, `name_taken` 409,
  `rate_limited` 429 (with `Retry-After`).
- Failed logins are limited per account and per IP
  (`server.loginLimit`, default 5 and 20 per 5 minutes); registrations per
  IP (`server.registerPerIpPerHour`, default 10).

## Session flow

```
client                                   server
  | -- hello {protocol, token, gameId} --> |
  | <-- welcome {tickRate, serverTick,     |
  |      account, characters, modules} --- |
  | -- createCharacter / selectCharacter ->|
  | <-- enter {mapId, instance, self,      |
  |      entities[], chunkRefs[]} -------- |
  | <-- tick deltas, events ... ---------> |
  | -- intents ... ----------------------> |
```

`welcome.modules` lists enabled module IDs and versions so the client loads
matching client parts.

`hello.token` comes from the auth endpoints; an unknown or expired token is
refused with fatal `bad_token`, a banned account with fatal `banned`. One
connection per account: a new `hello` kicks the old connection with
`logged_in_elsewhere`. `welcome.account` is `{name, role}` and
`welcome.characters` lists `{id, name, mapId}`. In the lobby (after
`welcome`, before `enter`) the client sends `createCharacter {name}`,
`deleteCharacter {id}` (both answered with `characters {characters}`) and
`selectCharacter {id}` (answered with `enter`). Character errors are
non-fatal: `bad_name` (1-16 letters, digits or `_`), `name_taken` (names
are unique on the server without regard to case), `too_many_characters`
(`server.maxCharacters`, default 5), `no_character` (not on this account),
`world_full`. Intents and `needChunk` before `enter` get `not_playing`;
character messages after it get `already_playing`. Guest login (M1-M2,
decision 0008 B) is gone (decision 0022). `enter` also carries the current `tick`
and the map's `width`, `height`, `tileSize`, `floors`, `tilesets` (in
order; chunk tiles are global tile IDs through this list) and `layers`
(`{id, pass}`, decision 0017) and, from protocol 4, its `properties`
(decision 0047). The browser
fetches tileset and sprite definitions from `GET /game/content.json`
(decision 0011).

## Server -> client messages

| Type | Purpose |
|------|---------|
| `welcome` | Handshake result. |
| `characters` | The account's characters after a create or delete. |
| `error` | Fatal or non-fatal error with code. |
| `enter` | Player entered a map instance: full snapshot of visible state. |
| `delta` | Per tick, only if something changed: `{tick, enter[], update[], leave[]}`. `update` carries changed components only. |
| `chunk` | Tile data for a chunk `{floor, cx, cy, hash, layers}`; sent on demand. |
| `chunkRefs` | Chunks that came into view `{add: [{floor, cx, cy, hash}], drop: [{floor, cx, cy}]}`; sent before the tick's `delta` (decision 0016). |
| `tiles` | Tile changes inside a chunk in view `{floor, cx, cy, hash, tiles: [{x, y, layer, tile}]}` (tile overrides, live edit, building); `hash` is the chunk's new hash. |
| `event` | One-shot broadcast event `{name, data}` (damage number, chat line, effect). |
| `ack` / `reject` | Result for an intent: `{seq}` or `{seq, code}`. Sent after that tick's `delta`, so the state an ack led to has already arrived. |
| `pong` | Time sync reply. |
| `kick` | Disconnect with reason. |
| `commandResult` | `{id, ok, output}` for a `command`. |
| `mapProperties` | `{properties}`: the current map's `properties` changed (live edit, hot reload); protocol 4, decision 0047. |

## Client -> server messages

| Type | Purpose |
|------|---------|
| `hello` | Handshake. |
| `createCharacter`, `selectCharacter`, `deleteCharacter` | Character management. |
| `intent` | `{seq, name, data}`: any registered intent. |
| `needChunk` | Request chunk data the client does not have cached (by hash). Only chunks in view are served; others get a non-fatal `chunk_not_in_view`. |
| `ping` | Time sync. |
| `command` | `{id, line}`: an admin command line; answered with `commandResult`. |

Core intents: `core:step {dir}`, `core:moveTo {x, y, floor}`, `core:stop`,
`core:face {dir}`, `core:interact {entityId}`. Modules register more
(`combat:setTarget`, `chat:say`, `inventory:move`, ...).

## Replication rules

- A component replicates according to its `sync` setting: `observers` (any
  player who can see the entity), `owner` (only the controlling player),
  `none`.
- The server tracks, per player, which entities are in view. Entering view
  sends all `observers` components; leaving sends `leave`.
- Updates are whole-component replacements. A component may define an
  `observerView` that trims what players other than its owner receive
  (`core:movement` sends others only the step in progress, not the rest
  of the path). Per-field deltas were measured and not needed (decision
  0048).
- A player sees entities on its floor within `viewRadius` tiles in both
  directions, and the chunks overlapping that square on every floor
  (decision 0016). `enter.chunkRefs` lists the chunks in view; `chunkRefs`
  messages update the list as the player walks.
- Chunk tile data is per instance (template plus tile overrides); clients
  cache it in memory (and optionally IndexedDB) keyed by hash.

## Validation and limits

- Every incoming message is validated against its schema; invalid messages
  are counted and the connection is dropped after a threshold.
- Intents are rate-limited per connection (token bucket, default 30/s burst
  60) and per intent where modules specify.
- Every message of any type also spends from a second bucket per
  connection (default 100/s, burst 200); a connection that empties it is
  kicked with `flooding` (decision 0053).
- One remote IP may hold `server.connectionsPerIp` game sockets (default
  16); more get HTTP 429 at the upgrade. Loopback is not limited.
- Maximum message size 64 KB inbound (8 MB for editor sessions, whose
  edits can carry whole content files; `MAX_EDITOR_INBOUND_BYTES`).
- Idle timeout 60 s without ping.

## Reconnect

On disconnect the character stays in the world for a configurable linger
time (`server.lingerMs`, default 10 s; modules such as combat may extend
it). Reconnecting with the same token resumes with a fresh `enter` snapshot:
`welcome.resumed` names the character and `enter` follows without
`selectCharacter`. Any login to the account resumes it, and an old
connection still open is kicked with `logged_in_elsewhere`. Kicks do not
linger. The browser client reconnects with backoff (0.5 s doubling to 8 s).
Decision 0024.

## Admin commands

`command {id, line}` runs an admin command line (`kick bob spamming`, a
leading `/` is allowed); the server answers `commandResult {id, ok,
output}`. The account's role decides what may run; every attempt except
`help` is written to the audit log. Decision 0023.

## Editor and admin channel (M8)

Protocol version 3. The live editor and the admin panel join the game
socket as an editor session (decision 0046): `hello {..., mode: 'editor',
tab?}` with the token of a moderator or admin account. The session has no
character and does not count as the account's one connection (a player
tab and editor tabs can be open together); it is answered with `welcome`
and never with `enter`. A player account gets fatal `forbidden`.

Client -> server (editor sessions only):

| Type | Purpose |
|------|---------|
| `edit` | `{id, ops, label?, target?: {instance}}`: edit operations (06). Without `target` they change the map templates and content and are written to the game folder; with `target` (`map#instance`) only `setTiles` on that instance's map, kept as its tile overrides. Admins only (TW1073). |
| `editStep` | `{id, redo}`: undo or redo this account's (and tab's) last edit. |
| `editCursor` | `{cursor: {map, floor, x, y, selection} \| null}`: where this editor points, for the others' presence. |
| `adminQuery` | `{id, what, before?}`: `players`, `instances`, `audit`, `edits` or `stats` for the admin panel (moderators too). |
| `command` | As for players: kick, mute, ban from the admin panel. |

Server -> client:

| Type | Purpose |
|------|---------|
| `editResult` | `{id, ok, problems, files, version, canUndo, canRedo}` for an `edit` or `editStep`. A refused edit changes nothing; `problems` carry codes, files and fixes. `ok` with a TW1074 warning: saved, applies after a restart. |
| `edits` | `{by, ops, target, version}`: another editor's applied edit, so tabs patch their copy (tile edits) or fetch the project again. |
| `editPresence` | `{self, editors: [{session, name, color, cursor}]}` whenever an editor joins, leaves or moves. |
| `projectChanged` | `{version, external, droppedSteps}`: files changed outside the editor (an agent's CLI edit, a text editor); undo steps that no longer apply are dropped. |
| `adminInfo` | `{id, what, data}`: the answer to an `adminQuery`. |

Edits are queued and applied at the start of the next tick, in arrival
order, so the world and every client see one consistent order. Bulk data
goes over HTTP with the same session token (`Authorization: Bearer`):
`GET /editor/api/project`, `/editor/api/schemas` and
`/editor/api/instance?key=` (an instance's overrides). In `flagstone dev`
the page on the same machine gets an admin session with
`POST /editor/api/login {name}` and the page's dev token. See 06.
