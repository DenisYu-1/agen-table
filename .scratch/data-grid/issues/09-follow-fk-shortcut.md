# 09: Follow foreign key shortcut

Status: ready-for-human

Spec: `.scratch/data-grid/spec.md` (stories 19).

**What to build:** a shortcut on a selected foreign key cell that opens the referenced row (the value-panel button stays).

**Blocked by:** 04.

- [x] A selected, non-NULL foreign key cell shows a link icon at its right edge; click opens the referenced table filtered to that row
- [x] Cmd/Ctrl+click on the cell does the same
- [x] Composite keys follow as the panel button does; NULL in any key column shows no icon
- [x] E2e: select an FK cell, click the icon, referenced row shown
