# 05: Desktop app opens the page

Status: ready-for-agent

Spec: `.scratch/foundation/spec.md`

**What to build:** one command opens an Electron window showing the same page, served on a random port with a per-launch token, with data in `~/.agentable/`.

**Blocked by:** 03.

- [ ] Main process starts `createHandler` on 127.0.0.1 and injects the token
- [ ] `contextIsolation` on, no Node integration in the renderer, navigation away from the app refused
- [ ] Quitting stops the server
- [ ] `node:sqlite` is shown to work inside the shipped Electron version (ADR 0003)
- [ ] Small Electron suite: launch, token injection, one request round-trip; uses temp folders; runs in CI
