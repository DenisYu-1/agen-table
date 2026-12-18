# 02: Release Agentable and bump Upside

**What to build:** column order works in Upside's Database View.

**Blocked by:** 01 (merged to `main`).

**Status:** ready-for-human

- [x] The user has agreed to publishing the release
- [x] A new library release is published (`library.yml`, run by hand)
- [x] In the `ide` repository: the tarball URL in the Database Module's `package.json`, the lockfile and `docs/adr/spec-database-module.md` name the new release
- [x] In Upside, a column of a Table tab can be moved and stays moved after a reload
- [ ] `pnpm check` passes in `ide`

**Left:** released as v0.0.6; the bump is DenisYu-1/ide#75. `pnpm check` did not pass in one local run (timeouts under load, and `e2e/settings.spec.ts:98` depends on test order; details in the PR), and CI did not start (GitHub billing). A human has to get a clean run and merge.
