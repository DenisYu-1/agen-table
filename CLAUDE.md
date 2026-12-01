# Agentable

All-in-one database app: an Electron Desktop app and an embeddable library (used by UpsIDE). Apache-2.0.

## Commands

pnpm workspaces: `packages/{shared,server,app,desktop}`. Node 22.13+.

- `pnpm install`
- `pnpm dev`: the app in the browser, with the server in the same process (random port and token, printed and opened). Its path buttons open the OS file dialog (Linux needs `zenity`). Restart after server changes; `BROWSER=none` skips opening.
- `pnpm desktop`: builds and opens the Desktop app (Electron; data in `~/.agentable/`). The first run downloads Electron.
- `pnpm engines:up`: start the test engines (Docker; MySQL 43306, MariaDB 43307, PostgreSQL 45432) and the SSH container (127.0.0.1:42222), and set up TLS and SSH keys on them; rerun after a container is recreated. Needed by `pnpm test` and `pnpm test:e2e`. All checkouts and worktrees share them; leave them running.
- `pnpm check`: everything below, in order.
- `pnpm lint`, `pnpm typecheck`, `pnpm depcruise` (architecture rules), `pnpm test` (Vitest).
- `pnpm test:e2e` (builds the app, runs Playwright with system Chrome; `AGENTABLE_E2E_WORKERS` sets the worker count).
- `pnpm test:desktop` (builds the Desktop app, runs the Electron suite with temp folders; opens windows, so headless Linux needs `xvfb-run -a`).

## Docs


- Terms: `GLOSSARY.md`. Decisions: `docs/adr/`. Order of work: `docs/roadmap.md`.
- UI source of truth: `design/Database app design.html` (a bundled page; unpack its `__bundler/*` scripts to read it). Where a spec departs from the design, the spec says so and wins.
- Specs and issues are local markdown: `.scratch/<feature>/spec.md`, tickets in `.scratch/<feature>/issues/NN-slug.md` with a `Status:` line (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`).
- Do not commit unless asked.
