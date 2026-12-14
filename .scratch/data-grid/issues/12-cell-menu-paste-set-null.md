# 12: Paste and Set NULL in the cell menu

Status: ready-for-agent

Spec: `.scratch/data-grid/spec.md` (stories 32-37, and 38 for Paste).

**What to build:** paste the clipboard's text into one cell, and set one cell to NULL, as Pending changes.

**Blocked by:** 11.

- [x] Paste, from the menu or with Ctrl/Cmd+V, fills the cursor's cell only, whatever is selected, as a Pending change
- [x] It is checked as typing is: a UUID column takes a dashed UUID or hex; bad binary is refused and shown as it is for typing
- [x] Ctrl/Cmd+V while a cell is being typed into stays the input's own
- [x] Where the clipboard cannot be read, the user is told and nothing changes
- [x] Set NULL changes the cursor's cell only
- [x] Set NULL is hidden for a NOT NULL column, a column whose nullability is not known yet, and a cell that shows NULL already
- [x] Both are hidden in Console results, read-only tables and rows marked for deletion; Ctrl/Cmd+V does nothing there
- [x] Both work on a new row
- [x] E2e: paste by menu and by key, into a UUID column and with bad binary; Set NULL; apply and read back; what the menu hides
- [x] Desktop suite: Paste from the menu works
