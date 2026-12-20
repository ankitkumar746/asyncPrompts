# Security policy

asyncPrompts' page can put text in front of a coding agent that runs commands
on your machine, so security problems here matter. Thank you for reporting
them privately.

## Reporting a vulnerability

**Please don't open a public issue.** Use GitHub's private reporting instead:
the repository's **Security** tab → **Report a vulnerability**. Only the
maintainer sees the report, and we can work on a fix privately before it is
published.

Include what you can: the version or commit, how to reproduce it, and what an
attacker gains.

This is a one-person project, so responses are best effort: expect an
acknowledgement within 7 days. Once a fix is released, the advisory credits
you unless you'd rather it didn't.

## Supported versions

Only the latest commit on `main` gets security fixes.

## What's in scope

The security model is in [`docs/ARCHITECTURE.md` §6](docs/ARCHITECTURE.md#6-http--ui-transport-srchttp).
In scope, for example:

- Anything that lets a web page, another site, or another local OS user read
  or answer cards, or get text in front of the agent: a way around the login
  link and token, the `127.0.0.1` host and origin checks, or the file and
  socket permissions.
- Script running in the page from agent-written content (Markdown, Mermaid
  diagrams, code blocks, images), or a way around the Content-Security-Policy.
- Reading files outside the allowed folders through image attachments.
- The Mac app (`npm run desktop`) doing more than its two permissions: connect
  to the hub's private socket, and see that something changed in the data
  folder (names only). It runs in Apple's App Sandbox without network access,
  so reaching the internet, the saved cards or any other file of yours would be
  a bug. The exact rules are in `scripts/desktop.ts`.

Out of scope:

- Anything that needs a process already running as **your own OS user** (for
  example the agent's own shell): it can read browser storage and saved cards
  directly. This is a documented, accepted risk.
- Denial of service by a holder of a valid token beyond the documented rate
  limits.
- Vulnerabilities in dependencies with no path to exploit them through
  asyncPrompts (please report those upstream).
