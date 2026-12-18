# 02: Release Agentable and bump Upside

**What to build:** column order works in Upside's Database View.

**Blocked by:** 01 (merged to `main`).

**Status:** ready-for-agent

- [ ] The user has agreed to publishing the release
- [ ] A new library release is published (`library.yml`, run by hand)
- [ ] In the `ide` repository: the tarball URL in the Database Module's `package.json`, the lockfile and `docs/adr/spec-database-module.md` name the new release
- [ ] In Upside, a column of a Table tab can be moved and stays moved after a reload
- [ ] `pnpm check` passes in `ide`
