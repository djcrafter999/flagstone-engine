# Versioning and the public API

Flagstone follows [Semantic Versioning](https://semver.org/) from 1.0.0
(decision 0056). All engine and module packages share one version
(lockstep, decision 0054): `@flagstone-engine/cli@1.4.2` goes with
`@flagstone-engine/sim@1.4.2` and every module at 1.4.2. Upgrade them together.

## What is public

The public API is everything a game, a game-local module or a tool can
rely on:

- **Package exports:** what each package's `exports` entry points export,
  as recorded in `api/<package>.api.md`. Deep imports into `dist/` are not
  public.
- **Game project formats:** `flagstone.config.ts`, content JSON, map
  files, entity placements and script signatures (`docs/03`,
  `flagstone schema`).
- **The CLI:** command names, options, `--json` output fields and exit
  codes (`flagstone docs cli`).
- **Problem codes:** a code keeps its meaning; new codes may appear.
- **Module APIs:** what each module's `ctx.use('<id>')` returns, its
  config, content types, intents and events.

Not public: anything marked `@internal`, the editor's HTTP API, the admin
endpoint's wire format, log line texts, and the look of the default UI.

## What each version may change

| Change | Patch | Minor | Major |
|--------|-------|-------|-------|
| Bug fixes that keep documented behaviour | yes | yes | yes |
| New exports, options, CLI commands, problem codes, config fields with defaults | | yes | yes |
| Deprecating something (it keeps working, with a warning and a TSDoc `@deprecated`) | | yes | yes |
| Removing or renaming anything public, changing a type incompatibly, a new required field | | | yes |
| A game format change that needs authors to edit files | | | yes |

A deprecated API keeps working for the rest of that major version and is
listed in `CHANGELOG.md` with what to use instead.

## Protocol and save data

- **Protocol** (`PROTOCOL_VERSION`, now 4): the browser client is built
  from the same version as the server, so a version mismatch only happens
  with a page open across an upgrade; the server refuses its hello with
  `protocol_mismatch` and the player reloads the page. Bots and other clients built on `@flagstone-engine/bots` must use
  the same minor version as the server. The protocol version can change in
  a minor release.
- **Database:** schema migrations run automatically when the server opens
  the database (`flagstone db migrate --dry-run` lists pending ones). A
  release never needs a manual migration; older engines refuse a database
  migrated by a newer one. Take a backup before upgrading
  (`docs/deploy.md`).
- **Saved components:** a module that changes a persisted component's
  shape raises the component's `version` and provides `migrate`, so saved
  characters and maps load in any later 1.x.

## How changes are checked

- `tools/release/test/api.test.ts` compares each package's exported
  declarations with `api/<package>.api.md`. An intended change is
  recorded with `pnpm api:update`, and the diff shows reviewers exactly
  what changed in the public API. The same test refuses new exports
  without a TSDoc comment.
- `CHANGELOG.md` gets an entry for every user-visible change, grouped by
  version, with upgrade notes for anything deprecated or breaking.
