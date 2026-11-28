Status: ready-for-agent

# Foundation: monorepo, Desktop app shell, Embedding API, CI, releases, parallel e2e

Decisions: ADR 0001, ADR 0003. Vocabulary: `GLOSSARY.md`.

## Problem Statement

There is a design and no code. Before features, the project needs a shape that runs as a Desktop app, can be embedded in UpsIDE, is tested in parallel, and ships from GitHub.

## Solution

A pnpm monorepo with an empty but real app: the Desktop app opens, shows the shell from the design, and talks to its server over the Embedding API. CI checks every PR and a manual workflow publishes installers.

## User Stories

1. As a user, I want to download a dmg or AppImage from a GitHub Release, so that I can run Agentable without installing Node or Docker.
2. As a user, I want the app to open one window with the design's shell in light, dark or system theme, so that I can see it works.
3. As a user, I want my data in `~/.agentable/`, so that it survives updates.
4. As a user, I want the embedded server bound to 127.0.0.1 on a random port and protected by a token, so that nothing else can reach my databases.
5. As an embedder, I want to mount the server half as a `(req, res, next)` handler with my own data folder, so that Agentable lives inside my product.
6. As an embedder, I want React components that take their data access and callbacks as props, so that they use my token and theme.
7. As a maintainer, I want `pnpm dev` to run the UI in a browser against the server, so that UI work is fast.
8. As a maintainer, I want `pnpm check` to run everything CI runs.
9. As a maintainer, I want every PR and push to `main` checked in GitHub Actions.
10. As a maintainer, I want one manual workflow to version, tag, build and publish a release.
11. As a maintainer, I want e2e tests to run in parallel locally and in CI, so that the suite stays fast as it grows.
12. As a maintainer, I want a released app file format to carry a version number, so that later versions can upgrade it.

## Implementation Decisions

- pnpm workspaces, strict TypeScript, Node 22+ (raise if `node:sqlite` needs it), same tooling as UpsIDE.
  - `packages/shared`: types and API contract.
  - `packages/server`: Fastify inside; exported as `createHandler(options)` returning a Node `(req, res, next)` handler, plus `close()`.
  - `packages/app`: Vite + React + Tailwind; exports its components and is also the Desktop app's page.
  - `packages/desktop`: Electron main and preload. `contextIsolation` on, no Node integration.
- `createHandler` options: `dataDir`, `homeDir` (for `stores.json`), `secrets` (keychain by default, replaceable), `store` identity (`id`, label, project folder name). The library reads no environment variables; only the Desktop app and test entries do.
- Architecture rules via dependency-cruiser: app never imports server; shared imports neither; server and app never import Electron.
- Security: 127.0.0.1 only, random port and token per launch, token and `Origin` checked on every request. Database content is untrusted and never rendered as HTML.
- App-owned files carry a `version`. SQLite schema changes are numbered migrations run at start. A file written by a newer version is not overwritten.
- Library release asset: a prebuilt `npm pack` tarball attached to the GitHub Release (UpsIDE ADR 0032). No npm registry.
- Packaging: electron-builder, macOS arm64 and x64 dmg (ad-hoc signed), Linux AppImage. Release notes explain the macOS first-launch step, as Redis Deck does.
- CI jobs run in parallel: `static` (lint, typecheck, depcruise), `unit` (Vitest with MySQL, MariaDB, PostgreSQL service containers), `e2e`.
- Release: `workflow_dispatch` with a version input: check, bump, tag, create the Release, then a build matrix that smoke-tests each packaged app and uploads it.

## Parallel e2e

- Playwright with several workers (not one shared server).
- A worker fixture starts its own server on a free port with its own temp `dataDir` and `homeDir` and an in-memory secret store. No test touches the real `~/.agentable/` or the real keychain.
- Database engines run once (`docker compose`, non-default host ports so they do not clash with the developer's own). Each worker creates its own database (`e2e_w<index>_<run>`), so two runs on one machine do not collide. SQLite: a file per worker.
- Worker count is configurable by one environment variable; the same suite runs unchanged in CI.
- A small separate Electron suite: launch, token injection, one request round-trip.

## Testing Decisions

- Server tests call the real handler over HTTP against real engines; no mocked drivers.
- One test mounts `createHandler` inside a plain `node:http` server under a path prefix, which proves embeddability.
- The packaged smoke check launches the built app and asserts that the API answers.

## Out of Scope

Connections and every database feature; auto-update, signing, notarization, Windows, Docker image, browser distribution; the UpsIDE Module.

## Needs the maintainer

Creating the public GitHub repository, and a release token secret if `main` is protected (Redis Deck uses `RELEASE_PAT`).
