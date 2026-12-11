# 10 - Security

How a Flagstone server defends itself, what the limits are, and how to
report a problem. The review behind this page is decision 0053; fuzzing
is decision 0052.

## Threat model

The server is authoritative (D3): it trusts nothing a browser sends. The
attackers we design for are:

- **A cheating player** with a modified client: sends intents the UI would
  not, reads everything the server sends, replays and reorders messages.
- **An anonymous flooder** who opens many sockets or sends many messages
  to slow the tick for everyone.
- **A credential attacker** guessing passwords or registering accounts in
  bulk.

Out of scope: an attacker on the server machine, a malicious game author
(scripts and modules run with the server's rights), and volumetric
network floods, which belong to the host or a proxy in front of it.

## Where untrusted bytes enter

| Entry | Guard |
|-------|-------|
| WebSocket upgrade (`/ws`) | per-IP socket limit, `maxPayload` 8 MB at the socket |
| Each frame | message bucket, size limit (64 KB; 8 MB for editor sessions), codec decode with depth, key and length limits, zod schema |
| Intents | intent bucket, the intent's own zod schema, the handler's game rules (range, line of sight, ownership) |
| Editor operations | moderator or admin role, own-key lookups, the same validation as files on disk |
| `POST /auth/*` | 4 KB body limit, login limits per account and per IP, registration limit per IP, scrypt hashes |
| `POST /admin/*` | loopback only (not through a proxy) and a per-run bearer token |
| Static files | only files the game's content names, resolved inside the game or client folder |

What the server sends is limited too: components marked `sync: owner`
reach only their owner, other players' paths are hidden
(`observerView`), and content a module marks `serverOnlyContent` (loot
tables, dialogue trees, shop stock) never reaches the browser.

## Limits

| Limit | Default | Setting |
|-------|---------|---------|
| Intents per connection | 30/s, burst 60 | `GameServer` options |
| Messages of any type per connection | 100/s, burst 200, then kick `flooding` | `GameServer` options |
| Invalid messages before kick | 10 | `GameServer` options |
| Inbound message size | 64 KB (8 MB editor) | protocol constants |
| Idle connection | 60 s | `GameServer` options |
| Game sockets per remote IP | 16 (loopback unlimited) | `server.connectionsPerIp` |
| Failed logins | 5 per account, 20 per IP, per 5 minutes | `server.loginLimit` |
| Registrations per IP | 10 per hour (not for a dev server's own machine) | `server.registerPerIpPerHour` |

Behind a reverse proxy, start the server with `--trust-proxy` so per-IP
limits see the player's address and not the proxy's (decision 0050).

## Headers

Every HTTP response carries `X-Content-Type-Options: nosniff`,
`Referrer-Policy: same-origin`, `X-Frame-Options: SAMEORIGIN` and
`Content-Security-Policy: frame-ancestors 'self'; object-src 'none';
base-uri 'self'`. Set HSTS at the TLS proxy (the deployment guide's
Caddy setup does).

## Checks that keep it true

- `tools/fuzz`: random and mutated frames against both codecs, and
  schema-guided hostile messages against a live starter world; 10 minutes
  in CI (`pnpm test:fuzz`).
- `pnpm audit` in the `pnpm check` CI job.
- Session tests for every limit above.

## Reporting a vulnerability

Please report security problems privately through GitHub's "Report a
vulnerability" on the repository's Security tab, not in a public issue.
Include the version, what you did and what happened. We aim to answer
within a week and to publish a fixed release and an advisory together.
