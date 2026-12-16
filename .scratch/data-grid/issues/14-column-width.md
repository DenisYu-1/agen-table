# 14: Column width

Status: done

**What to build:** change a grid column's width by dragging its right edge, in Table tabs and Console results (both are `DataGrid.tsx`).

**Blocked by:** None. It touches `DataGrid.tsx`, as tickets 10-13 do.

- [x] Dragging the right edge of a column header changes that column's width: at least 40px, no maximum (the 280px cap does not hold for a resized column)
- [x] A drag, or a click on the edge, never sorts
- [x] The first resize freezes every column at its current width, so only the dragged one changes and the grid scrolls sideways
- [x] Rows stay one line high; a cut value still ends in an ellipsis
- [x] Double-click on the edge fits the column to its header and the longest value among the rows drawn; there is no other reset
- [x] Table tab: widths are part of the Tab's kept state. In the embeddable `TableTab` they survive a reload (the standalone Workbench does not restore Table tabs at all); they also survive a new filter, a new sort and Reload, and go when the Tab is closed
- [x] Console: widths last until the next run; switching between the result sets of one run keeps them
- [x] Mouse only: no keyboard resize (decided)
- [x] E2e: drag, double-click fit, no sort on drag, widths after a page reload in a Table tab, widths gone after a new Console run

## After merge (Upside, `ide` repository)

Publish a new library release (`library.yml`), then bump the tarball URL in `modules/database/package.json`, the lockfile and `docs/adr/spec-database-module.md`.
