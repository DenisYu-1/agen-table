Status: ready-for-agent

# Data grid: browse, filter, edit, review, apply, export

Design board: "Workbench" (grid tab, review dialog). Needs: workbench.

## Problem Statement

Most daily database work is looking at rows and fixing a few. Writing SQL for each is slow and risky.

## Solution

A table tab with a grid: filter, sort, edit cells, add and delete rows, review the generated SQL, apply in one transaction. Console results use the same grid, read only.

## User Stories

1. As a user, I want to double-click a table and see its rows in pages, with the total or an estimate.
2. As a user, I want WHERE and ORDER BY fields above the grid, and to see the query the grid runs.
3. As a user, I want to sort by clicking a column header.
4. As a user, I want column types and primary and foreign key marks in the header.
5. As a user, I want keyboard movement and range selection, and to copy cells and rows.
6. As a user, I want to edit a cell, set NULL or DEFAULT, add rows and mark rows for deletion.
7. As a user, I want pending changes highlighted and counted, and to revert them.
8. As a user, I want to review the exact SQL before anything is applied.
9. As a user, I want all changes applied in one transaction, all or nothing, with the database's error shown on failure and my edits kept.
10. As a user, I want to be told when a row changed or vanished under me, instead of overwriting it.
11. As a user, I want a value panel for long text, JSON and binary, and the column's constraints.
12. As a user, I want to follow a foreign key to the referenced row.
13. As a user, I want a table without a primary or unique key, and any Read-only connection, to be read only with the reason shown.
14. As a user, I want Confirm writes honoured when I apply.
15. As a user, I want to export a table, filter or result as CSV, JSON, SQL INSERTs or Markdown.
16. As a user, I want to reload, and to be warned before losing pending changes.
17. As a user, I want a `BINARY(16)` column shown, copied, edited and filtered as a UUID, not as hex.
18. As a user, I want a date picker for `DATE`, `DATETIME` and `TIMESTAMP` cells while editing.
19. As a user, I want a shortcut on a selected foreign key cell that opens the referenced row.

## Implementation Decisions

- Rows are identified by primary key, else a non-null unique key. Updates and deletes match the key and the original values of the changed columns, and must affect exactly one row, otherwise the whole transaction rolls back.
- The grid sends structured changes; the server builds parameterized statements with quoted identifiers. The reviewed SQL and the executed statements come from the same builder.
- The WHERE and ORDER BY fields are raw SQL by design: the user already has a Console. On a Read-only connection the engine session is read only.
- The grid is virtualized. Export streams from the server to a file and is not limited to loaded rows.
- CSV export neutralizes spreadsheet formula injection, with an option to export raw.

## Testing Decisions

- Builder: per-Engine tests that apply edits and read the rows back, including NULL, decimals, JSON, binary, composite keys and concurrent change.
- E2e: filter, edit, review, apply; a failing apply keeps edits; a read-only table cannot be edited.

## Out of Scope

Import, editing Console results, cross-table editing, charts.
