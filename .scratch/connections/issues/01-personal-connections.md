# 01: Save and manage Personal connections

Status: ready-for-human

Spec: `.scratch/connections/spec.md` (stories 1, 4, 5). Design boards: "Home · connections", "New connection".

**What to build:** the user creates a Connection for MySQL, MariaDB, PostgreSQL or SQLite in the New connection flow, saves it without testing, sees it on the home page, and can edit, duplicate and delete it.

**Blocked by:** None (can start immediately).

- [x] The form shows the fields each Engine needs; no password is asked for or stored yet
- [x] Personal connections are kept in `connections.json` in the data folder: versioned, hand-readable, one schema that Project connections will share
- [x] Each Connection has a stable random `id` and an `updatedAt`
- [x] Unknown fields survive a write; a file written by a newer version is not overwritten
- [x] A file that fails schema validation is reported and not overwritten
- [x] Edit, duplicate (new `id`) and delete work
- [x] Server tests over HTTP with a temp data folder; e2e creates a Connection, reloads, still there
- [x] No Redis or SQL Server options (spec, "Departures from the design")
