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

Workflow: `.github/workflows/release.yml`, run by hand on `main`. It calls `ci.yml`, builds the library in a job without secrets, then bumps, tags and creates a draft Release (`scripts/release.sh`, which a re-run can repeat), builds and smoke-checks the installers, and publishes the draft once all are attached. `RELEASE_PAT` is needed only if `main` is protected. The workflow has passed actionlint but has never run, so its four boxes stay open until the first release.

Local: `pnpm --filter @agentable/desktop dist` writes `packages/desktop/dist-electron/`. The smoke check is the Desktop suite against the installer itself: `scripts/smokeInstaller.sh <dmg or AppImage>`. It passed on the arm64 dmg and on the Linux arm64 AppImage in a container (mounted with FUSE). The x64 builds have not been smoke-checked this way.

The AppImage's launcher (electron-builder's) adds `--no-sandbox` where user namespaces are blocked, as on Ubuntu 24.04+; the release notes give an AppArmor profile, not yet tried on such a system.

Also here: the app allows one instance per profile; the fonts' OFL texts and `LICENSE` are in the installers and the library tarball. No app icon yet (Electron's default is used).
