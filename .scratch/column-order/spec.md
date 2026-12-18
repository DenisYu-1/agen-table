Status: ready-for-agent

# Column order in the Grid

## Problem Statement

A table or a Console result shows its columns in the order the database gives them. In a wide table the columns the user wants to compare are far apart, so the user must scroll left and right and keep values in their head. The only way to change the order today is to write a SELECT with its own column list, which gives up the Table tab.

## Solution

The user drags a column header left or right to move the column, in a Table tab and in a Console result. Only what the Grid shows changes; the database is not touched. A Table tab keeps the order as long as the Tab lives, like column widths. A "Reset column order" button brings back the database's order.

## User Stories

1. As a user, I want to drag a column header to another place, so that the columns I compare sit side by side.
2. As a user, I want a line to mark where the column will land while I drag, so that I drop it where I mean to.
3. As a user, I want a plain click on a header to still sort, so that moving columns does not cost me sorting.
4. As a user, I want a drag never to sort, so that my rows stay as they are when I move a column.
5. As a user, I want dragging the right edge of a header to still resize, so that resizing and moving do not get in each other's way.
6. As a user, I want a moved column to keep its width, so that my sizing is not lost.
7. As a user, I want to move columns in a Console result, so that I can arrange a result without rewriting the query.
8. As a user, I want a Table tab to keep my column order through a page reload, so that I do not arrange the columns again.
9. As a user, I want a Table tab to keep my column order through a new WHERE, a new ORDER BY, a header sort and Reload, so that changing the rows does not change the layout.
10. As a user, I want the order to go when I close the Tab, so that opening the table again starts from the database's order.
11. As a user, I want a Console's column order to last until the next run, with each result set of one run keeping its own, so that switching between results does not lose it.
12. As a user, I want arrow keys and other keyboard moves to follow the columns as shown, so that the cursor goes where I see it go.
13. As a user, I want a selected range to be the block I see, so that selecting adjacent columns selects just those.
14. As a user, I want Copy to put values in the order shown, so that what I paste matches the screen.
15. As a user, I want a pasted value to land in the cell I see the cursor on, so that moving columns never writes to the wrong column.
16. As a user, I want the cells of a new row in the same order as the rows read, so that I fill them in under the right headers.
17. As a user, I want Pending changes to stay on their columns when I move columns, so that my edits are not moved to another column.
18. As a user, I want the value panel, following a foreign key, Set NULL and Add to filter to act on the column I see the cursor on, so that moving columns changes no behaviour.
19. As a user, I want two columns with one name to move on their own, so that a joined result can be arranged too.
20. As a user, I want a column added to the table after I arranged it to show at the end, so that my arrangement is kept and the new column is still there.
21. As a user, I want a dropped or missing column to just disappear from my order, so that a schema change does not break the Grid.
22. As a user, I want the row numbers to stay first, so that they always mark the row.
23. As a user, I want a "Reset column order" button that shows only when the order differs from the database's, so that I can get back in one click and see no clutter otherwise.
24. As a user, I want Reset column order to leave widths as they are, so that I lose only what the button names.
25. As a user, I want Export, Modify table, Copy DDL, the explorer tree and the generated SQL to keep the database's order, so that arranging my view never changes what I hand to others or to the database.
26. As a user of a product that embeds Agentable, I want column order to work and be kept in its Table tabs with no setup, so that I get it by updating.

## Implementation Decisions

- The change is in the app package's one Grid component, used by both Table tabs and Console results. The server and the database are not involved.
- The order is display only. Row values, selection sources, Pending changes, paste targets and foreign key following keep addressing columns by their place in the data; the Grid maps shown place to data place. Keyboard moves, selection ranges and Copy work on shown places.
- Columns are identified the same way column widths identify them: by name, with later columns of the same name numbered.
- A kept order is applied to the columns that are there: names not found are ignored, columns not named go to the end in data order.
- The Table tab's kept state gains an optional column order, next to the column widths. Kept state without it means the database's order, so old kept state stays valid. No host has to change: the state is already opaque to hosts.
- A Console keeps the order per result set, in memory, until the next run, as it does widths.
- Mouse only, as with resizing: no keyboard way to move a column.
- The row-number column cannot be moved and nothing can be dropped before it.
- "Reset column order" sits in the Grid's bottom bar and is shown only when the shown order differs from the data order.
- Delivery: after merge, a new library release, then a bump of the tarball URL, the lockfile and the Database Module spec in Upside. Upside needs no code change. Publishing the release needs the user's agreement at that time.

## Testing Decisions

- One seam: the Playwright e2e suite, driving a real Table tab and a real Console in the browser. Tests check what the user sees: header order, cell values, clipboard text, rows after a reload. They do not look at kept state or component internals.
- Prior art: the column width e2e spec, which drags a header edge, checks that a drag does not sort, reloads the page and runs a Console again.
- Cases: drag moves header and cells together; drag does not sort and click still does; a moved column keeps its width; Copy of a range follows the shown order; a cell edited after a move changes the right column in the database; the order survives a page reload, a new filter and Reload; a Console's order goes with a new run; Reset column order restores and then hides itself.

## Out of Scope

- Changing the column order in the database (ALTER TABLE).
- Hiding or pinning columns.
- Remembering an order per table after its Tab is closed.
- Moving columns by keyboard.
- Exporting in the shown order.
- Restoring Table tabs in the standalone Workbench, which does not restore them today.

## Further Notes

- No ADR: the choice is easy to reverse. No new glossary term.
- Story 17 and 18 are where a mistake would cost data: the edit-after-move e2e case guards them.
