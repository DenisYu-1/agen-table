# 13: Query history

Status: ready-for-agent

Spec: `.scratch/workbench/spec.md` (stories 19, 21 (part)). Design board: "Workbench · console, grid, assistant".

**What to build:** the user searches what ran, where, when, how long and with what result, and opens an entry into a Console.

**Blocked by:** 06.

- [ ] History is SQLite (`node:sqlite`) in the data folder, with numbered migrations run at start
- [ ] It has a retention limit
- [ ] It records the actor (`you` for now)
- [ ] Statements that set passwords are redacted before being written, with table-driven tests
- [ ] Failed and cancelled runs are recorded as such
- [ ] Search, and open an entry into a Console
- [ ] Writing history does not block or fail a query
