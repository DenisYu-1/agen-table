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
