# 01: Browse a table in a grid

Status: ready-for-human

Spec: `.scratch/data-grid/spec.md` (stories 1, 2, 3, 4, 13 (read-only session)). Design board: "Workbench" (grid tab).

**What to build:** double-click a table and see its rows in a virtualized grid, in pages, with the total or an estimate. WHERE and ORDER BY fields sit above the grid and the query the grid runs is shown. Clicking a column header sorts. Headers show the column type and primary and foreign key marks. Console results use the same grid, read only.

**Blocked by:** None (can start immediately).

- [ ] Double-click a table opens a table tab with the grid; pages load on demand and the grid stays smooth on large tables
- [ ] Total row count or an estimate is shown, and says which it is
- [ ] WHERE and ORDER BY are raw SQL fields; an error from the database is shown and the grid keeps its last rows
- [ ] The query the grid runs is visible
- [ ] Header click sorts and updates ORDER BY; header shows type, PK and FK marks
- [ ] On a Read-only Connection the engine session is read only
- [ ] Console results render in the same grid, read only
- [ ] Driver contract tests per Engine cover paging, filter and sort; e2e: open, filter, sort
