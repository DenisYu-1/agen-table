# 12: Paste and Set NULL in the cell menu

Status: ready-for-agent

Spec: `.scratch/data-grid/spec.md` (stories 32-37, and 38 for Paste).

**What to build:** paste the clipboard's text into one cell, and set one cell to NULL, as Pending changes.

**Blocked by:** 11.

- [ ] Paste, from the menu or with Ctrl/Cmd+V, fills the cursor's cell only, whatever is selected, as a Pending change
- [ ] It is checked as typing is: a UUID column takes a dashed UUID or hex; bad binary is refused and shown as it is for typing
- [ ] Ctrl/Cmd+V while a cell is being typed into stays the input's own
- [ ] Where the clipboard cannot be read, the user is told and nothing changes
- [ ] Set NULL changes the cursor's cell only
- [ ] Set NULL is hidden for a NOT NULL column, a column whose nullability is not known yet, and a cell that shows NULL already
- [ ] Both are hidden in Console results, read-only tables and rows marked for deletion; Ctrl/Cmd+V does nothing there
- [ ] Both work on a new row
- [ ] E2e: paste by menu and by key, into a UUID column and with bad binary; Set NULL; apply and read back; what the menu hides
- [ ] Desktop suite: Paste from the menu works
