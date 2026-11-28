# 07: Embeddable library

Status: ready-for-human

Spec: `.scratch/foundation/spec.md`

**What to build:** a host program shows Agentable inside itself: it mounts the handler under a path prefix and renders the components with its own data access and callbacks. The library builds as an installable tarball.

**Blocked by:** 06.

- [x] Components take data access and callbacks as props; the Desktop app uses the same ones
- [x] Styles are scoped so they do not change the host page; React is not bundled
- [x] A test mounts `createHandler` in a plain `node:http` server under a prefix
- [x] `npm pack` output installs into an empty folder and its server and component entries load
- [x] The library never names UpsIDE

Build: `pnpm build:library` writes `dist/library/agentable-<version>.tgz`. Tests: `test/library.test.ts` (tarball, needs the npm registry), `e2e/host.spec.ts` (a host page, `packages/app/host/`, on the built library).

A host uses:

- `agentable/server`: `createHandler`, `memorySecrets`. The host strips its prefix from `req.url` before calling the handler (Express `app.use` does). `store` is required; `origin` replaces the default `http://127.0.0.1:<port>`; CORS is the host's job.
- `agentable/react`: `Agentable` (`fetchJson`, optional `theme` with `onThemeChange`), `createFetchJson(token, prefix)`.
- `agentable/style.css`, imported by the host. `Agentable` fills its parent.

`secrets` has no keychain default yet (connections spec), and nothing reads `store` before it.

For 08: the build copies a root `LICENSE` into the tarball if there is one. The bundled fonts (tarball and installers) are under the SIL OFL, whose text is not shipped yet.
