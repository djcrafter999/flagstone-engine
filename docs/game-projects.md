# Start a game with Claude Code

Each Flagstone game is its own repository and its own Claude Code
project, built on the published `@flagstone-engine/*` packages.
`flagstone new` writes everything the repository needs; this page covers
the steps around it.

## 1. Create the game

```
npx @flagstone-engine/cli new mygame --name "My Game"
cd mygame
npm install
npx flagstone validate
npx flagstone test
```

Besides the game itself (`content/`, `scripts/`, `tests/`), the folder
holds:

| File | What it is for |
|------|----------------|
| `CLAUDE.md` | How an agent works on the game: read order, checks after each step, rules, engine issues, upgrades |
| `docs/design.md` | What the game is. Kept current as the game changes |
| `AUTHORING.md` | The folder, content formats, scripts and tests |
| `CREDITS.md` | Every art, sound and music source and its license |
| `art-source/` | Art packs as you got them. Git ignores it, except its README |
| `.claude/settings.json` | Installs packages when a session starts without `node_modules`, and allows the `flagstone` and `npm` commands |
| `.github/workflows/ci.yml` | `npm ci`, `validate`, `test` and `build` on every push and pull request |
| `.nvmrc` | The Node version CI uses |
| `Dockerfile`, `deploy/` | The production server ([Deployment](deploy.md)) |

## 2. Put it on GitHub

```
git init
git add .
git commit -m "Start My Game from flagstone new"
```

Then create a repository on GitHub, add it as `origin` and push. Commit
`package-lock.json`: CI installs from it.

Make the repository **private** if it will hold art you paid for. Most
commercial packs let you ship their art in a game but not share the files,
and a public repository shares them. A public game uses its own art or
freely licensed art, listed in `CREDITS.md`.

## 3. Create the Claude Code project

1. Create a project for the game and attach its repository.
2. Use an environment whose network allows the npm registry
   (`registry.npmjs.org`). The default trusted list includes it.
3. Paste project instructions such as these, with your own names:

```text
This project builds My Game, a Flagstone game, in <owner>/mygame.
Follow CLAUDE.md in the repository. Work on a branch per issue and open
a pull request; merge it yourself once its checks pass. The backlog is
the repository's issues.
Engine problems are reported as issues on djcrafter999/flagstone-engine
(public): never push there and never patch the engine in this game.
Keep paid art out of public places: art packs stay in art-source/.
```

If Claude should file engine issues itself, its GitHub access needs to be
able to open issues on public repositories; otherwise it writes the issue
text for you to post.

## 4. Work on the game

Write what the game should be in `docs/design.md`, open issues for the
first steps, and give each one to Claude. `npx flagstone dev` plays the
game locally; the editor is at `/editor/` on the same server.

## Upgrading the engine

Read the [CHANGELOG](../CHANGELOG.md), then move every `@flagstone-engine/*`
package to the new version together:

```
npm install @flagstone-engine/cli@latest @flagstone-engine/server@latest ...
npx flagstone validate
npx flagstone test
```

A patch release (`1.0.x`) only fixes bugs; a minor release (`1.x.0`) adds
features and may deprecate some, with upgrade notes
([Versioning](versioning.md)).
