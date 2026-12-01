# 12: Restore open tabs

Status: ready-for-human

Spec: `.scratch/workbench/spec.md` (stories 18). Design board: "Workbench · console, grid, assistant".

**What to build:** after a restart the user's open Console tabs and their text are back.

**Blocked by:** 05.

- [x] Tabs, their order, text and Connection are restored
- [x] Restoring does not connect or run anything by itself
- [x] A tab whose Connection is gone keeps its text
- [x] E2e: restart and find the tabs

## Limit (review)

`consoles.json` keeps the typed text as it is, so an `IDENTIFIED BY` password typed and not yet run is on disk in the data folder until the tab is closed. History redacts (`server/src/redact.ts`); tabs do not, because the text must come back exactly after a restart. Decision: documented, not changed.
