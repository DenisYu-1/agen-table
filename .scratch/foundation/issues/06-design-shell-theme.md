# 06: Design shell and theme

Status: ready-for-agent

Spec: `.scratch/foundation/spec.md`

**What to build:** the shell from the design (empty areas) with light, dark and system theme; the choice survives a restart.

**Blocked by:** 03.

- [ ] Layout, colors and fonts follow `design/Database app design.html`; fonts ship with the app, nothing is loaded from the network
- [ ] Light, dark and system themes
- [ ] The theme is saved in a settings file in the data folder, with a `version`
- [ ] A settings file written by a newer version is not overwritten (tested)
- [ ] E2e: change theme, reload, still applied

SQLite schema migrations come with the workbench spec, the first to need a table.
