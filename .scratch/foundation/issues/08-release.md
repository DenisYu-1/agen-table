# 08: Release workflow

Status: ready-for-agent

Spec: `.scratch/foundation/spec.md`

**What to build:** one manual GitHub workflow publishes a release with installers and the library tarball.

**Blocked by:** 05, 07.

- [ ] `workflow_dispatch` with a version input: check, bump, tag, create the Release
- [ ] Matrix builds macOS arm64 and x64 dmg (ad-hoc signed) and Linux AppImage
- [ ] Each packaged app passes a smoke check (launches, API answers) before upload
- [ ] The library tarball is attached
- [ ] Release notes explain the macOS first-launch step
- [ ] `LICENSE` (Apache-2.0) and a short README exist
- [ ] One real release seen (needs the maintainer: repository, release token if `main` is protected)
