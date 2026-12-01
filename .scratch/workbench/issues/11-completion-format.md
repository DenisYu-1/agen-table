# 11: Completion and format

Status: ready-for-agent

Spec: `.scratch/workbench/spec.md` (stories 8, 17). Design board: "Workbench · console, grid, assistant".

**What to build:** the Console completes keywords, tables and columns for the Engine's dialect, and formats SQL on request.

**Blocked by:** 03, 06.

- [ ] Completion offers keywords, tables and columns from the cached introspection
- [ ] Refresh in the explorer also refreshes completion
- [ ] Format works for each dialect and does not change what the SQL means; text it cannot format is left as it is
- [ ] Any new formatter dependency (likely `sql-formatter`) works in the library build
