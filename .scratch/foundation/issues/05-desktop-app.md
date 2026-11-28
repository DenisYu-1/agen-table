# 05: Desktop app opens the page

Status: ready-for-human

Spec: `.scratch/foundation/spec.md`

**What to build:** one command opens an Electron window showing the same page, served on a random port with a per-launch token, with data in `~/.agentable/`.

**Blocked by:** 03.

- [x] Main process starts `createHandler` on 127.0.0.1 and injects the token
- [x] `contextIsolation` on, no Node integration in the renderer, navigation away from the app refused
- [x] Quitting stops the server
- [x] `node:sqlite` is shown to work inside the shipped Electron version (ADR 0003)
- [ ] Small Electron suite: launch, token injection, one request round-trip; uses temp folders; runs in CI

Run: `pnpm desktop`. Suite: `pnpm test:desktop`. The suite passes locally on macOS arm64 and the CI `desktop` job is written; its box stays open until a run is seen on GitHub.

No preload: the page already takes the token from its URL, so the main process loads it that way and the renderer is given nothing else. `node:sqlite` is shown in the unpackaged app (Electron 45.5.0); the packaged one is for 08.
