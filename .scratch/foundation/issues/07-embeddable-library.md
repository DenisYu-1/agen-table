# 07: Embeddable library

Status: ready-for-agent

Spec: `.scratch/foundation/spec.md`

**What to build:** a host program shows Agentable inside itself: it mounts the handler under a path prefix and renders the components with its own data access and callbacks. The library builds as an installable tarball.

**Blocked by:** 06.

- [ ] Components take data access and callbacks as props; the Desktop app uses the same ones
- [ ] Styles are scoped so they do not change the host page; React is not bundled
- [ ] A test mounts `createHandler` in a plain `node:http` server under a prefix
- [ ] `npm pack` output installs into an empty folder and its server and component entries load
- [ ] The library never names UpsIDE
