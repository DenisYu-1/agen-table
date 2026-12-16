Status: ready-for-agent

# Data grid: browse, filter, edit, review, apply, export

Design board: "Workbench" (grid tab, review dialog). Needs: workbench.

## Problem Statement

Most daily database work is looking at rows and fixing a few. Writing SQL for each is slow and risky.

In a wide table it is hard to see which row the cursor is on, and after a foreign key is followed the row it was followed from is lost. Narrowing a table to a value seen in a cell means typing the condition by hand, with the right literal for the column. Copy has no menu, and Paste does not exist.

## Solution

A table tab with a grid: filter, sort, edit cells, add and delete rows, review the generated SQL, apply in one transaction. Console results use the same grid, read only.

The Current row is highlighted across all its cells, and stays so after a foreign key is followed. A right-click on a cell opens the cell menu: Copy, Paste, Set NULL, Add to filter and Filter by this.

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

Current row:

20. As a user, I want the whole row highlighted when I click a cell, so that I can read across a wide table.
21. As a user, I want the clicked cell still marked inside the highlighted row, so that I know which cell the keys, Copy and edits act on.
22. As a user, I want Copy, ranges, dragging and the keys to work as before, so that a click and Ctrl/Cmd+C still copies one cell.
23. As a user, I want the highlight to follow the cursor when I move it by keyboard, so that it helps me without a mouse too.
24. As a user, I want the row I followed a foreign key from to stay highlighted, whether I used the icon, Ctrl/Cmd+click or the value panel, so that I find my place when I come back.
25. As a user, I want the highlight kept on Reload and when I switch tabs, so that I do not lose my place.
26. As a user, I want the highlight cleared by a new filter or sort, so that an unrelated row is not highlighted and changed by mistake.

Cell menu:

27. As a user, I want a menu on right-click of a cell, in Table tabs and Console results, so that I find what I can do with the cell.
28. As a user, I want a right-click to move the cursor to the cell, so that the menu acts on what I pointed at.
29. As a user, I want a right-click inside a selected range to keep the range, so that I can copy all of it from the menu.
30. As a user, I want to close the menu with Escape or a click elsewhere, and to use it by keyboard, so that it behaves like any menu.
31. As a user, I want to copy the cell or the range from the menu, with the same text as Ctrl/Cmd+C, so that both agree.
32. As a user, I want to paste the clipboard's text into one cell, from the menu or with Ctrl/Cmd+V, so that I need not open the cell first.
33. As a user, I want a pasted value to be a Pending change checked like a typed one, so that a UUID column takes a dashed UUID and bad binary is refused.
34. As a user, I want to set one cell to NULL from the menu, so that I need not reach for the toolbar.
35. As a user, I want Set NULL hidden for a NOT NULL column and for a cell that is NULL already, so that I am not offered what cannot work.
36. As a user, I want Paste and Set NULL hidden in Console results, read-only tables and rows marked for deletion, so that the menu shows only what applies.
37. As a user, I want Copy, Paste and Set NULL on a new row, but no filter items, so that I can fill it in the same way.
38. As a Desktop app user, I want Copy and Paste in the menu to work there too, so that it is no worse than the browser.

Filter from a cell:

39. As a user, I want Add to filter to append the cell's condition to the WHERE field, so that I narrow the rows step by step.
40. As a user, I want Filter by this to replace the WHERE field with the cell's condition, so that I start again from one value.
41. As a user, I want to see the condition in the menu before I choose, so that I know what will be written.
42. As a user, I want both items to run at once, so that I need not press Apply.
43. As a user, I want to be asked first when I have Pending changes, so that a filter does not drop them.
44. As a user, I want my ORDER BY left as it is, so that filtering does not change the order.
45. As a user, I want WHERE text I typed but did not apply kept by Add to filter, so that my typing is not lost.
46. As a user, I want my existing filter to keep its meaning when a condition is added, so that an `OR` in it does not let other rows in.
47. As a user, I want the same condition not added twice, so that the filter stays readable.
48. As a user, I want a NULL cell to give `IS NULL`, so that the filter finds the rows.
49. As a user, I want a UUID column's condition written as a dashed UUID, so that I can read it, and still matched against its bytes.
50. As a user, I want a date or time condition to hold the exact value of the cell, so that it finds the row I clicked.
51. As a user, I want numbers, text, binary, JSON and XML written so that my Engine compares them correctly, so that the clicked row is among the results.
52. As a user, I want a cell with an edit not yet applied to filter by the value in the database, so that the filter finds its row.

## Implementation Decisions

- Rows are identified by primary key, else a non-null unique key. Updates and deletes match the key and the original values of the changed columns, and must affect exactly one row, otherwise the whole transaction rolls back.
- The grid sends structured changes; the server builds parameterized statements with quoted identifiers. The reviewed SQL and the executed statements come from the same builder.
- The WHERE and ORDER BY fields are raw SQL by design: the user already has a Console. On a Read-only connection the engine session is read only.
- The grid is virtualized. Export streams from the server to a file and is not limited to loaded rows.
- CSV export neutralizes spreadsheet formula injection, with an option to export raw.

Current row and cell menu:

- The Current row is the row that holds the cursor. It is derived from the selection, not kept as state of its own, and is only a look: what is copied or changed is still the selection or the cursor's cell. With a range over several rows, only the cursor's row is the Current row.
- Ctrl/Cmd+click on a foreign key cell puts the cursor there before it follows. The row landed on is not made current.
- A new filter or sort clears the selection, and also the cell the edit toolbar acts on. Reload keeps both.
- Both Table tabs and Console results get the menu from the one Grid. The Table tab gives the Grid what filters; where it is not given, the filter items are not shown.
- The menu reuses the look of the existing menus; no menu library is added. It stays inside the window at its edges.
- Paste fills the cursor's cell only, whatever is selected, and goes through the same parsing as typing. Paste while a cell is being typed into is the input's own.
- Set NULL changes the cursor's cell only, as the toolbar's button does. A column whose nullability is not known yet is treated as NOT NULL.
- The Desktop app allows reading and writing the clipboard for its own page's origin, and still refuses every other permission. This narrows an earlier rule that refused all.
- If the clipboard cannot be read, the user is told; nothing is changed.
- The condition is built in the app's grid model from the Engine, the column's type and the value as it was read. The literal and quoting helpers that follow a foreign key are reused.
- Literals: numbers bare (what is not a plain number, such as `NaN`, is quoted); dates and text quoted as read; binary as the Engine's hex literal; a UUID column as a dashed UUID, which the existing step turns into bytes before the request is sent. `UUID_TO_BIN` is not used: MariaDB does not have it.
- JSON and XML are compared as text, by the rule the change builder uses to match original values.
- Add to filter joins with `AND` to what the WHERE field holds. What is there is put in brackets if it contains `OR` (also `XOR` or `||`, also inside a string: the extra brackets do no harm). An identical condition already there is not added again. A different condition on the same column is never replaced.
- Both items are always shown for a saved row, also with an empty WHERE field. They go through the same path as Apply, so the discard question and the database's error work as they do now.

## Testing Decisions

- Builder: per-Engine tests that apply edits and read the rows back, including NULL, decimals, JSON, binary, composite keys and concurrent change.
- E2e: filter, edit, review, apply; a failing apply keeps edits; a read-only table cannot be edited.

Current row and cell menu. A good test does what the user does and checks what the user, the clipboard or the database sees, not class names or state. Two existing seams, no new one:

- The e2e suite against the app, per Engine where literals differ, is the main seam: highlight after a click, after keys, and after following a foreign key and coming back; cleared by a filter; right-click Copy, Paste and Set NULL; what the menu hides; both filter items, with an existing `OR`, with Pending changes, and on NULL, UUID, date, decimal and JSON cells. The clicked row must be among the rows found. Prior art: the Grid's selection, types, edit and reload e2e tests, which already read the clipboard.
- Unit tests of the grid model, for the table of literals per Engine and for joining filters. Prior art: its tests of following a foreign key.
- The Desktop suite's test that the page gets no permissions is extended: the clipboard is allowed, all else is still denied.

## Out of Scope

Import, editing Console results, cross-table editing, charts.

Also: pasting a block over several cells, filters other than equality (not equal, greater than, contains), filtering a date by its whole day, filtering Console results, a menu on column headers or row numbers, and setting NULL over a range.

## Further Notes

- A dashed UUID works in the WHERE field only straight after a UUID column and `=`, `<>`, `!=` or `<=>`. Inside `IN (…)` it is sent as typed and finds nothing. The menu always writes `=`.
- Single-precision floats may not equal their shown value on every Engine, so an equality filter on one can miss the clicked row.
- A `--` comment at the end of the WHERE field would swallow a condition added after it on the same line. It is left as a known limit.
