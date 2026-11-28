# 06: Design shell and theme

Status: ready-for-human

Spec: `.scratch/foundation/spec.md`

**What to build:** the shell from the design (empty areas) with light, dark and system theme; the choice survives a restart.

**Blocked by:** 03.

- [x] Layout, colors and fonts follow `design/Database app design.html`; fonts ship with the app, nothing is loaded from the network
- [x] Light, dark and system themes
- [x] The theme is saved in a settings file in the data folder, with a `version`
- [x] A settings file written by a newer version is not overwritten (tested)
- [x] E2e: change theme, reload, still applied

SQLite schema migrations come with the workbench spec, the first to need a table.

The choice is in `<dataDir>/settings.json` (`packages/server/src/settings.ts`), read and written through `GET`/`PUT /api/settings`; the top bar button flips light and dark, Settings > Appearance picks System, Light or Dark. The shell is the design's Home and Appearance boards; Workbench is not built (its nav entry is disabled), so Settings says "Back to connections" where the design says "Back to workbench".
