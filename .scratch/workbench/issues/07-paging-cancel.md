# 07: Paged results and cancel

Status: ready-for-agent

Spec: `.scratch/workbench/spec.md` (stories 9, 10). Design board: "Workbench · console, grid, assistant".

**What to build:** a huge result loads in pages without freezing the app, and a running query can be cancelled.

**Blocked by:** 05.

- [ ] Results are loaded in pages; the server does not read the whole result into memory first
- [ ] Row count says when more rows are still unread
- [ ] Cancel stops the query in the database, not only in the UI, and the Console stays usable
- [ ] SQLite risk, check first: `node:sqlite` is synchronous in a worker, and ending the worker may not interrupt a long single step and loses an open transaction. Record what is possible before building
- [ ] Driver contract tests cover paging and cancel on every Engine; e2e per Engine: cancel
