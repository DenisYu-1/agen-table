# 09: Write guards

Status: ready-for-human

Spec: `.scratch/workbench/spec.md` (stories 15, 16). Design board: "Workbench · console, grid, assistant".

**What to build:** writes are confirmed according to Confirm writes, with a row estimate where one can be had, and UPDATE or DELETE without WHERE asks first on every Tier.

**Blocked by:** 06, 08.

- [x] Confirm writes never, outside transactions and always are each honoured
- [x] UPDATE or DELETE without WHERE asks even when Confirm writes is never
- [x] An unclassifiable statement is confirmed as a write
- [x] A row estimate is shown where one can be had, without running the write
- [x] The confirmation shows the Connection, its Tier and the statements
- [x] Table-driven tests for which statements ask; e2e for both warnings

## Notes (review)

- `DO $$...$$` and `PREPARE p AS ...` (PostgreSQL), `PREPARE s FROM '...'` (MySQL, MariaDB) and labelled `lbl: BEGIN NOT ATOMIC ...` are read for UPDATE or DELETE without WHERE. A body that is not read through counts as without WHERE unless a WHERE plainly follows the verb: it errs toward asking.
- Limits: `PREPARE s FROM @var` and `EXECUTE` of a statement prepared earlier are not followed (the text is not in the statement); `CREATE RULE ... DO DELETE` and function bodies are definitions and do not ask.
- The confirmation lists every statement, scrollable, with the number of statements without WHERE on top.
- Manual mode begins no transaction before statements the Engine refuses inside one (`CREATE DATABASE`, `CREATE INDEX CONCURRENTLY`, `REINDEX ... CONCURRENTLY`, tablespaces and the like).
