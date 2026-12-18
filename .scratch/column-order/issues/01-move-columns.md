# 01: Move columns in the Grid

**What to build:** the user drags a column header left or right to move the column, in a Table tab and in a Console result. See `../spec.md` (all user stories except 26's delivery).

**Blocked by:** None (can start immediately).

Status: done

- [x] Dragging a column header moves the column, header and cells together; a line marks where it will land
- [x] A click on a header still sorts; a drag never sorts; dragging the right edge still resizes
- [x] The row-number column cannot be moved and nothing can be dropped before it
- [x] A moved column keeps its width; two columns with one name move on their own
- [x] Keyboard moves, selection ranges and Copy follow the order shown; new-row cells show in that order
- [x] After a move, an edit or paste changes the column under the cursor; Pending changes stay on their columns; value panel, Follow foreign key, Set NULL and Add to filter act on the column under the cursor
- [x] Table tab: the order is part of the kept state; it survives a page reload (embeddable `TableTab`), a new WHERE, a new ORDER BY, a header sort and Reload, and goes when the Tab is closed. Kept state without an order still loads
- [x] A column not named in a kept order shows at the end; a name no longer there is ignored
- [x] Console: the order is kept per result set until the next run
- [x] "Reset column order" in the Grid's bottom bar shows only when the order differs, restores the database's order and leaves widths
- [x] Export, Modify table, Copy DDL, the explorer tree and generated SQL keep the database's order
- [x] E2e, like the column width spec: move, no sort on drag, width kept, Copy order, edit after a move lands in the right column, order after reload / new filter / Reload, Console order gone after a new run, Reset

**Decisions:** a move collapses the selection to the cursor cell, which goes with its column (a range may no longer be one block). An order equal to the data order is not kept. The Grid does not scroll by itself while a header is dragged past the edge of the view.
