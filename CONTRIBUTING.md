# Contributing to Flagstone

Thank you for helping. Issues and pull requests are welcome here.

## Issues

Open an issue for a bug, a missing feature or a confusing doc. For a bug,
include the Flagstone version (the `@flagstone-engine/*` version in your
game's `package.json`), what you ran, what
you expected and what happened. The output of a command run with `--json`
helps.

Security problems: do not open an issue; follow [SECURITY.md](SECURITY.md).

## Pull requests

Flagstone is developed in a separate repository, and each release is
published here as one commit. Because of that, pull requests are not
merged in this repository. When a pull request is accepted, its change
is brought into the development repository with you credited as a
co-author, and the pull request is closed with a note naming the release
that carries it.

Before opening one:

- Run `pnpm install` and `pnpm check` (build, typecheck, lint, tests).
  For client, UI or editor changes, run `pnpm build` and `pnpm test:e2e`
  too.
- Add tests for new behaviour.
- Add a line to `CHANGELOG.md` for a change users will notice.
- If you change a public export on purpose, run `pnpm api:update` and
  read [docs/versioning.md](docs/versioning.md) for what each kind of
  version may change.
- Do not add a dependency without saying why in the pull request.

For a larger change, open an issue first so we can agree on the approach.

## License

By contributing you agree that your contribution is licensed under the
repository's [LICENSE](LICENSE).
