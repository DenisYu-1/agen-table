# 13: Query history

Status: ready-for-human

Spec: `.scratch/workbench/spec.md` (stories 19, 21 (part)). Design board: "Workbench · console, grid, assistant".

**What to build:** the user searches what ran, where, when, how long and with what result, and opens an entry into a Console.

**Blocked by:** 06.

- [x] History is SQLite (`node:sqlite`) in the data folder, with numbered migrations run at start
- [x] It has a retention limit
- [x] It records the actor (`you` for now)
- [x] Statements that set passwords are redacted before being written, with table-driven tests
- [x] Failed and cancelled runs are recorded as such
- [x] Search, and open an entry into a Console
- [x] Writing history does not block or fail a query
