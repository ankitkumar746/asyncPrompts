# Contributing

Thanks for your interest. Please read this short guide before opening a pull
request.

## Licence and sign-off

asyncPrompts is licensed under the **Apache License 2.0** (see `LICENSE`).
Contributions are accepted under the same licence (its section 5).

Every commit must be signed off under the
[Developer Certificate of Origin](https://developercertificate.org/): a
statement that you wrote the change, or otherwise have the right to submit it
under this licence. Sign off with `git commit -s`, which adds a line like:

```text
Signed-off-by: Your Name <you@example.com>
```

Use your real name, and an email you're happy to publish (GitHub's
`…@users.noreply.github.com` address works).

Found a security problem? Don't open an issue: see [SECURITY.md](SECURITY.md).

## Workflow

- Branch from `main` using a conventional prefix: `feat/*`, `fix/*`, `chore/*`,
  `docs/*`, `test/*`, `refactor/*`.
- Use [Conventional Commits](https://www.conventionalcommits.org/) for commit
  messages (`feat: …`, `fix: …`).
- Open a pull request. Never push directly to `main`.

## Checks

```bash
npm ci
npm run ci        # lint → typecheck → unit/integration tests → build → e2e
```

The end-to-end tests use your installed **Google Chrome**. GitHub Actions runs
`npm run ci` on every pull request, and a `pre-push` git hook runs it locally
first (installed by `npm install`, via `simple-git-hooks`).

Changes in `desktop/` (the Mac app) also need these, on a Mac you leave alone
meanwhile (about 5 minutes). GitHub's Mac skips the window's checks: its screen is
too short for them.

```bash
swift test --package-path desktop
npm run desktop:check
```

After rebuilding (`npm run build`), the next Claude session's first
asyncPrompts call replaces the running hub with the new build; nothing to
kill. Tests and `npm run demo` use temp data dirs and never touch
`~/.asyncPrompts`.

## Architecture

Read [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) first. It explains the delivery model
(channels and long-poll fallback), the domain model, and the security
boundaries.
