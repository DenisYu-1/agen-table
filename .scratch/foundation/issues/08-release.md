# 08: Release workflow

Status: ready-for-human

Spec: `.scratch/foundation/spec.md`

**What to build:** one manual GitHub workflow publishes a release with installers and the library tarball.

**Blocked by:** 05, 07.

- [ ] `workflow_dispatch` with a version input: check, bump, tag, create the Release
- [ ] Matrix builds macOS arm64 and x64 dmg (ad-hoc signed) and Linux AppImage
- [ ] Each packaged app passes a smoke check (launches, API answers) before upload
- [ ] The library tarball is attached
- [x] Release notes explain the macOS first-launch step
- [x] `LICENSE` (Apache-2.0) and a short README exist
- [ ] One real release seen (needs the maintainer: repository, release token if `main` is protected)

Workflow: `.github/workflows/release.yml`, run by hand on `main`. It calls `ci.yml`, bumps, tags, creates a draft Release with the library tarball, builds and smoke-checks the installers, and publishes the draft once all are attached. `RELEASE_PAT` is needed only if `main` is protected. The workflow has passed actionlint but has never run, so its four boxes stay open until the first release.

Local: `pnpm --filter @agentable/desktop dist` writes `packages/desktop/dist-electron/`. The smoke check is the Desktop suite against the packaged app: `AGENTABLE_APP=<executable, relative to packages/desktop> pnpm --filter @agentable/desktop exec playwright test`. It passed (7/7, with `node:sqlite`, ADR 0003) on the arm64 dmg build, on the x64 app run from its mounted dmg under Rosetta, and on the Linux arm64 build in a container. The x64 AppImage was built but not run.

Also here: the app allows one instance per profile; the fonts' OFL texts and `LICENSE` are in the installers and the library tarball. No app icon yet (Electron's default is used).
