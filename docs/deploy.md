# Deploying a Flagstone game

From an empty machine to a public game at `https://play.example.com`.
The steps below are what the `deploy` CI job runs for every release,
except that it uses `localhost` as the domain.

You need:

- **Your machine:** Node.js 24.11 or newer, to make and test the game.
- **A server:** any Linux machine with a public IP address. One or two
  CPU cores and 1 GB of memory serve about 100 players
  ([Performance](performance.md) has the measurements). Ports 80 and 443
  must be open to the internet.
- **A domain name** whose `A` (and `AAAA` if the server has IPv6) record
  points at the server, for example `play.example.com`.

## 1. Make the game

On your machine:

```sh
npx @flagstone-engine/cli new mygame
cd mygame
npm install
npx flagstone dev          # open the printed URL; edit content, maps, scripts
npx flagstone test         # the game's scenario tests
```

The new folder has everything the steps below use: a `Dockerfile`, and in
`deploy/` a Docker Compose file, a Caddy configuration and systemd units.
Keep the game in git (its `.gitignore` already leaves out `node_modules/`,
`data/` and `dist/`).

## 2. Try the production server locally

```sh
npm run build               # flagstone build: the browser client into dist/client
npm start                   # flagstone start: http://127.0.0.1:3000
```

`flagstone start` is the production server: no file
watching, no `?name=` logins, logs to the terminal, saves the world when
stopped with Ctrl+C or SIGTERM. Players register on the start page.

## 3. Run it on the server with Docker (recommended)

Install Docker Engine with the Compose plugin on the server
(https://docs.docker.com/engine/install/), then copy the game there, for
example with `git clone`, and from the game folder:

```sh
echo "DOMAIN=play.example.com" > deploy/.env
docker compose -f deploy/compose.yaml up -d --build
```

This builds the game's image (`Dockerfile`: `npm ci`, `flagstone build`,
then a small image that runs `flagstone start` as an unprivileged user)
and starts three containers:

- **caddy** listens on ports 80 and 443, gets a TLS certificate for
  `DOMAIN` from Let's Encrypt, renews it, redirects HTTP to HTTPS and
  passes requests and WebSockets to the game.
- **network** holds the network that the other two share, and only sleeps.
  Caddy and the game can each crash or restart without cutting the other off.
- **game** is on the same network as Caddy, so only Caddy can reach port 3000. It
  runs with `--trust-proxy`, so login limits, per-IP connection limits
  and bans see each player's address rather than Caddy's
  (`docs/10-security.md`).

Open `https://play.example.com`. Useful commands, from the game folder:

```sh
docker compose -f deploy/compose.yaml ps                  # all running, game "healthy"
docker compose -f deploy/compose.yaml logs -f game        # one JSON object per line
docker compose -f deploy/compose.yaml exec game npx flagstone admin setrole ann admin
docker compose -f deploy/compose.yaml exec game npx flagstone inspect players
docker compose -f deploy/compose.yaml down                # stop (saves first); data stays
```

The database lives in the `game_data` volume (`/game/data` in the
container), and Caddy's certificates in `caddy_data`. Both survive
`down`, rebuilds and upgrades; `down -v` deletes them.

To make yourself an admin, register in the game, then run the `setrole`
line above with your account name. Admins and moderators open the
admin panel and live editor at `/editor/`.

**Disk space.** Two things grow until you limit them:

- Docker keeps every log line by default. To keep 30 MB per container, put this
  in `/etc/docker/daemon.json`, run `systemctl restart docker`, and make the
  containers anew with the `up` line above and `--force-recreate`:

  ```json
  { "log-driver": "json-file", "log-opts": { "max-size": "10m", "max-file": "3" } }
  ```

- Every `up --build` leaves build cache behind, about 1 GB each time for a small
  game. `docker builder prune -f` deletes what is not in use, and
  `docker image prune -f` the images of earlier versions. Neither touches the
  volumes with your data.

**A game made with Flagstone 1.6.0 or earlier** has two containers, and Caddy
owns the network. When Caddy crashes or restarts by itself, every page then
answers 502 until you run `docker compose -f deploy/compose.yaml restart`. To
fix it for good, copy
[`deploy/compose.yaml`](https://github.com/djcrafter999/flagstone-engine/blob/main/examples/template/deploy/compose.yaml)
over yours, keep your own changes, and run the `up` line above. The data and the
certificates stay.

## 3b. Or run it with systemd, without Docker

Install Node.js 24.11 or newer and Caddy (https://caddyserver.com/docs/install)
on the server. Then, as root:

```sh
useradd --system --create-home flagstone
git clone <your game repository> /srv/mygame     # the unit files expect /srv/<game id>
cd /srv/mygame
npm ci && npx flagstone build && npm prune --omit=dev
chown -R flagstone:flagstone /srv/mygame
cp deploy/mygame.service deploy/mygame-backup.* /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now mygame mygame-backup.timer
```

Put this in `/etc/caddy/Caddyfile` and run `systemctl reload caddy`:

```
play.example.com {
	encode zstd gzip
	header Strict-Transport-Security "max-age=31536000"
	reverse_proxy 127.0.0.1:3000
}
```

`journalctl -u mygame -f` shows the logs; `sudo -u flagstone npx
flagstone admin ...` in `/srv/mygame` runs admin commands.

### Memory after logins

The `Dockerfile` and the systemd unit set `MALLOC_MMAP_THRESHOLD_=1048576`,
because each login hashes the password in a 16 MB buffer and Linux's
allocator (glibc) otherwise keeps about 70 MB of those after they are freed.
A new game with 20 bots, after 120 more logins, held 138 MB with the setting
and 208 MB without it; tick times were the same, and 20 logins at one moment
took about 10 ms longer each. While many players log in at once memory still
rises by about 60 MB for a moment.

A game made before this setting was added gets the same by adding one line
and deploying again: `ENV MALLOC_MMAP_THRESHOLD_=1048576` after
`ENV NODE_ENV=production` in the last stage of its `Dockerfile`, or
`Environment=MALLOC_MMAP_THRESHOLD_=1048576` under `[Service]` in its systemd
unit (then `systemctl daemon-reload` and restart the game). It has no effect
on images without glibc, such as Alpine.

## 4. Backups

`flagstone db backup` copies the database while the server runs (SQLite
online backup) to `data/backups/<id>-<time>.db`.

- **Docker:** add a daily cron job on the server (`crontab -e`):

  ```
  17 4 * * * cd /path/to/mygame && docker compose -f deploy/compose.yaml exec -T game npx flagstone db backup --json >> backup.log 2>&1
  ```

  and keep 14 days with a second line:

  ```
  47 4 * * * cd /path/to/mygame && docker compose -f deploy/compose.yaml exec -T game find data/backups -name '*.db' -mtime +14 -delete
  ```

- **systemd:** `mygame-backup.timer` (enabled above) runs the backup daily
  and keeps 14 days.

Copy backups off the server too (for example `docker compose cp
game:/game/data/backups ./backups` and then `rsync` or your provider's
storage): a backup on the same disk does not survive losing the disk.

**Restore:** stop the game, delete what is left of the old database, put the
backup in its place, start the game again.

After a crash, `mygame.db-wal` and `mygame.db-shm` still lie beside the
database. They hold the old database's last changes. **Delete both before the
game starts on the backup.** If they stay, SQLite plays those changes into the
backup without a word, and you get the old world back. After a normal stop they
are already gone, and deleting them does nothing. The database must also belong
to the user the game runs as: `docker compose cp` makes it root's, and then the
game cannot write to it and every login fails. The steps below see to both, and
a mistyped backup name stops them before anything is deleted.

Everything since the backup is lost, so copy `data/` somewhere else first if
you may still want it.

- **Docker**, from the game folder, with the backup file in it:

  ```sh
  docker compose -f deploy/compose.yaml stop game
  docker compose -f deploy/compose.yaml cp ./mygame-2026-12-11T04-17-00Z.db game:/game/data/restore.db
  docker compose -f deploy/compose.yaml run --rm --no-deps --user root game sh -ec '
    test -s data/restore.db
    rm -f data/mygame.db-wal data/mygame.db-shm
    mv -f data/restore.db data/mygame.db
    chown node:node data/mygame.db
  '
  docker compose -f deploy/compose.yaml start game
  ```

- **systemd**, as root:

  ```sh
  systemctl stop mygame
  install -o flagstone -g flagstone -m 644 ./mygame-2026-12-11T04-17-00Z.db /srv/mygame/data/restore.db &&
    rm -f /srv/mygame/data/mygame.db-wal /srv/mygame/data/mygame.db-shm &&
    mv -f /srv/mygame/data/restore.db /srv/mygame/data/mygame.db
  systemctl start mygame
  ```

### What a crash loses

A normal stop (Ctrl+C, SIGTERM, `docker compose stop`, a restart for an
update) saves everything first. If the server dies without stopping (a
power cut, the kernel's out-of-memory killer, `kill -9`), start it again
on the same database, as Docker and systemd do on their own. Then:

- **The database opens** and needs no repair: SQLite runs in WAL mode and
  every save is one transaction, which is either all on disk or not at
  all.
- **At most one save interval is lost**: the world comes back as it was
  at the last save, at most `server.saveIntervalMs` (default 10 seconds)
  before the crash. Players may find themselves a few steps back.
- **Nothing is duplicated or half-written.** Every save writes all
  unsaved changes together, so an item that moved between two players
  (a trade) or between a player and the map (dropped, picked up, put in
  a chest) is
  saved on both sides or on neither. Trades and logouts save at once,
  so a finished trade or a player who logged out is never lost.

Modules choose how their own data (their key-value store) is written:
`ctx.savedStore` goes with the saves, so a record never gets ahead of the
characters and maps it belongs to; `ctx.store` is written at once. Plots
and built tiles are written with the saves.

A crash test (`tools/crash`, part of `pnpm check`) checks this on every
change to the engine: it kills a server between saves, inside saves and
at random moments while players walk, trade, drop, pick up, store and bank items,
and restarts it on the same database each time.

## 5. Updates and upgrades

- **Game changes** (content, maps, scripts): pull them on the server and
  rebuild: `docker compose -f deploy/compose.yaml up -d --build`. Players
  are disconnected for a few seconds; the world is saved first and their
  characters are where they left them.
- **Flagstone upgrades:** on your machine, `npm install
  @flagstone-engine/cli@^1 <the other @flagstone-engine packages>@^1` (all engine
  packages share one version), run `npx flagstone validate` and `npx
  flagstone test`, commit, then deploy as above. Take a backup first:
  the server applies database migrations when it starts
  (`flagstone db migrate --dry-run` lists them). Minor and patch
  versions never break a game; a new major version comes with upgrade
  notes in `CHANGELOG.md` (`docs/versioning.md`).

## Troubleshooting

| Symptom | Check |
|---------|-------|
| Every page answers 502, and all containers are up | The containers no longer share a network: `docker compose -f deploy/compose.yaml restart`. With two containers instead of three, see "A game made with Flagstone 1.6.0 or earlier" above |
| Browser shows a certificate error | DNS for `DOMAIN` points at this server, ports 80 and 443 are open; `docker compose logs caddy` |
| `game` stays "starting" or restarts | `docker compose logs game`; problem codes are explained by `npx flagstone docs errors <code>` |
| Players are disconnected with `flooding` | A client sends over 100 messages a second; a modified client or a bot |
| Every player counts as one address | `--trust-proxy` is missing, or the proxy is not on the same machine |
| `TWC042` at start | The client was not built: run `flagstone build` (the Docker image does) |
