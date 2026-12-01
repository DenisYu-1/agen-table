# 07: Paged results and cancel

Status: ready-for-human

Spec: `.scratch/workbench/spec.md` (stories 9, 10). Design board: "Workbench · console, grid, assistant".

**What to build:** a huge result loads in pages without freezing the app, and a running query can be cancelled.

**Blocked by:** 05.

- [x] Results are loaded in pages; the server does not read the whole result into memory first
- [x] Row count says when more rows are still unread
- [x] Cancel stops the query in the database, not only in the UI, and the Console stays usable
- [x] SQLite risk, check first: `node:sqlite` is synchronous in a worker, and ending the worker may not interrupt a long single step and loses an open transaction. Record what is possible before building
- [x] Driver contract tests cover paging and cancel on every Engine; e2e per Engine: cancel

## What SQLite allows (probed before building, Node 26.12)

- `node:sqlite` has no `interrupt()` and no progress handler.
- `worker.terminate()` does not interrupt a step: it returned only when the step ended (9 s in the probe).
- A child process is killed at once, also inside a step, and starts in about 100 ms.
- A loop over `iterate()` can look for a cancel between rows. An open iterator keeps other connections from
  writing (`database is locked`) until `return()`.

So: ADR 0004.

## Notes

- Only the last statement of a run can be read on. Earlier results show their first 500 rows.
- Only statements classified as reading are paged; a write that returns rows is read whole.
- An unread result is dropped after 5 minutes, or when another Console of the Connection runs a write.
- Not verified: the SQLite iterator on the minimum Node (22.16); run on Node 26 and Electron's Node only.

## Notes (review)

`classify` calls a single SELECT a read even when it calls a function that writes, so it is paged and never confirmed. On PostgreSQL closing a cursor early commits what the function wrote so far. Decision: with no transaction open, the Driver reads a paged result inside `BEGIN TRANSACTION READ ONLY`, rolled back when the result is released; a writing function then fails with the Engine's read-only error, and nothing is half-written. In a transaction the user opened (manual mode) the write is theirs and can be rolled back.

Remaining limit: MySQL and MariaDB do not do this; a SELECT that calls a writing function is still paged there, and what the function wrote before the reading stops stays done. On every Engine such a SELECT is never asked about.
