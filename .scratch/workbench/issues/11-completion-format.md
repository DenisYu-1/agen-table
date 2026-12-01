# 11: Completion and format

Status: ready-for-human

Spec: `.scratch/workbench/spec.md` (stories 8, 17). Design board: "Workbench · console, grid, assistant".

**What to build:** the Console completes keywords, tables and columns for the Engine's dialect, and formats SQL on request.

**Blocked by:** 03, 06.

- [x] Completion offers keywords, tables and columns from the cached introspection
- [x] Refresh in the explorer also refreshes completion
- [x] Format works for each dialect and does not change what the SQL means; text it cannot format is left as it is
- [x] Any new formatter dependency (likely `sql-formatter`) works in the library build

## Notes

- Tables and columns come from the explorer's session and its cache, so the Console completes them only while its
  Connection is connected in the explorer; without that, keywords only. Completion keeps no cache of its own.
- Views are completed by name, not their columns: `Session.table` reads tables only. At most 20 tables'
  columns are read for one completion.
- Format (button, ⌥⌘L) takes the statements the selection touches, or all. A statement stays as it is when the
  formatter fails, when its tokens would be joined or split differently, or when it has a body with semicolons
  of its own.
- Typing over a selection is done by the editor: Chromium otherwise tried an inline style, which the Desktop
  app's content security policy refuses.
