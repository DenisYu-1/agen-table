# 02: Selection, copy, value panel, follow foreign key

Status: ready-for-human

Spec: `.scratch/data-grid/spec.md` (stories 5, 11, 12).

**What to build:** move around the grid by keyboard, select ranges, copy cells and rows, inspect a cell in a value panel, and jump from a foreign key value to the referenced row.

**Blocked by:** 01.

- [ ] Arrow, Tab, Home/End, page keys move the cursor; Shift extends a range selection
- [ ] Copy puts selected cells or rows on the clipboard as tab-separated text
- [ ] Value panel shows long text, JSON (formatted) and binary (hex) and the column's constraints
- [ ] Following a foreign key opens the referenced table filtered to that row
- [ ] E2e: select, copy, follow FK
