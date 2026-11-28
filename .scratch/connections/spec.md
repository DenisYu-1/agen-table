Status: ready-for-agent

# Connections: home, new connection, safety settings, import, Cross-check

Design boards: "Home · connections", "New connection". Decisions: ADR 0002, ADR 0003. Needs: foundation.

## Problem Statement

A user has databases described in `.env` files, in PhpStorm and in their head. They need them in one place, shared with their team without passwords, safe against mistakes on production, and consistent with UpsIDE.

## Solution

A home page listing Connections by Project, Tier, pinned and recent; a New connection flow (source, details, test and save); importers; and a Cross-check against other Stores.

## User Stories

Saving and browsing
1. As a user, I want to create a Connection for MySQL, MariaDB, PostgreSQL or SQLite.
2. As a user, I want to paste a connection URL (including JDBC) and have the form filled, with the password moved to the keychain.
3. As a user, I want a Test connection that shows each step (resolve, tunnel, reach, sign in, server version), so that I know where it fails.
4. As a user, I want to save without testing.
5. As a user, I want to edit, duplicate and delete a Connection.
6. As a user, I want to open a Project folder and see its Project connections.
7. As a user, I want to choose whether a Connection is stored in the Project or only on this machine.
8. As a user, I want search, pinned, recent, Project and Tier filters, in cards or list.
9. As a user, I want a first-run page with: open a Project, paste a URL, import, try the sample SQLite database.

Passwords and transport
10. As a user, I want passwords only in the OS keychain, never in a file.
11. As a user, I want to choose "ask every time" for a password.
12. As a user without a keychain, I want to be asked on each connect, and told why.
13. As a teammate who pulled a Project, I want to be asked for the missing password once.
14. As a user, I want an SSH tunnel with key file, SSH agent or password.
15. As a user, I want to be shown an unknown or changed SSH host key and decide.
16. As a user, I want TLS modes: disable, prefer, require, verify CA, verify full.

Safety
17. As a user, I want a Tier and a color per Connection, with the color visible wherever it is in use.
18. As a user, I want sensible defaults per Tier (production: Read-only connection on, Confirm writes always, verify full).
19. As a user, I want a Read-only connection to reject writes even if I try.
20. As a user, I want production Connections marked unmistakably.

Import
21. As a user, I want Connections found in a Project's `.env` (`DB_*`, `DATABASE_URL`) and test configuration offered to me, and saved only when I accept.
22. As a user, I want to import from PhpStorm (`.idea/dataSources.xml` and the local user file), reviewing before saving. Passwords are not read from the IDE.
23. As a user, I want already-added entries marked.

Cross-check
24. As a user, I want to be told on launch when my Connections or saved queries differ from another install's Store.
25. As a user, I want for each difference: copy here, copy there, or keep different.
26. As a user, I want to remember a choice: always take the newest, or never ask for this item.
27. As a user, I want to be asked every time a change would loosen safety, whatever I remembered.
28. As a user, I want a deletion shown as a difference, never applied by itself.
29. As a user, I want to run the Cross-check on demand and reset remembered choices.
30. As a user, I want copying a Connection to copy its password keychain to keychain (the OS may ask once).

## Implementation Decisions

- Project connections: `<project>/<store project folder>/datasources.json` (`.agentable/` for the Desktop app). Personal connections: `connections.json` in the data folder. One shared, versioned, hand-readable JSON schema. Unknown fields are preserved on write.
- A Connection has a stable random `id` and an `updatedAt`. The Cross-check matches by `id`, then by scope and name.
- `stores.json` entry: store `id`, label, data folder (absolute), project folder name, keychain service name. Missing or unreadable entries are skipped with a notice. The file is written atomically.
- "Keep different" records both versions' content hashes, so the user is asked again only after either side changes.
- Files from another Store or a pulled repository are untrusted input: schema-validated; a path to a key or certificate in them is shown to the user before first use, and nothing in them is ever executed.
- A password is bound to the endpoint it was saved for. If a Project connection's host, port or SSH host changes in the file, the app asks before sending the stored password there.
- Drivers: one internal `Driver` interface with declared capabilities (schemas, triggers, events, routines, grants, TLS, SSH). MySQL and MariaDB share one Driver (`mysql2`), PostgreSQL uses `pg`, SQLite uses `node:sqlite` in a worker. No external plugin loading.
- SSH through the `ssh2` library, not the system `ssh` binary.
- Read-only connection is enforced by the server, with a read-only session or file open on the engine in addition to refusing write statements.

## Departures from the design

No Redis cards or handoff, no SQL Server, no DBeaver or TablePlus import, no "From UpsIDE" import button (the Cross-check covers it), no MCP badge until spec 6.

## Testing Decisions

- Server HTTP tests against real engines, with an in-memory secret store and temp `homeDir`.
- Cross-check: two server instances sharing one temp `homeDir`.
- URL, `.env` and PhpStorm parsers: unit tests on fixture files.
- SSH: a tunnel test against an SSH container.
- E2e: first run; create, test, save; password never appears in any written file; one Cross-check round.
