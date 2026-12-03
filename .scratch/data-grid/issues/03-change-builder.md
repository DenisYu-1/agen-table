# 03: Change builder and atomic apply (server)

Status: ready-for-human

Spec: `.scratch/data-grid/spec.md` (stories 8 (SQL source), 9, 10, 13 (key rule)). Decisions: row identity, one builder, exactly-one-row.

**What to build:** the server takes structured changes (updates, inserts, deletes) for a table and builds parameterized statements with quoted identifiers. The same builder gives the SQL for review and the statements that run. Apply runs all in one transaction. No UI.

**Blocked by:** 01.

- [ ] Rows are identified by primary key, else a non-null unique key; a table with neither is reported as not editable with the reason
- [ ] Updates and deletes match the key and the original values of the changed columns, and must affect exactly one row; otherwise the whole transaction rolls back and the failure says which row changed or vanished
- [ ] NULL and DEFAULT are supported; values are parameters, identifiers are quoted per Engine
- [ ] Review SQL and executed statements come from the same builder
- [ ] On failure the database error is returned and nothing is applied
- [ ] Per-Engine tests apply edits and read rows back: NULL, decimals, JSON, binary, composite keys, concurrent change
