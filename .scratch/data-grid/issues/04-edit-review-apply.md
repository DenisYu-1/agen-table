# 04: Edit, review and apply

Status: ready-for-human

Spec: `.scratch/data-grid/spec.md` (stories 6, 7, 8, 9, 10, 13, 14). Design board: "Workbench" (grid tab, review dialog).

**What to build:** edit cells, set NULL or DEFAULT, add rows and mark rows for deletion. Pending changes are highlighted and counted and can be reverted. A review dialog shows the exact SQL; Apply sends it in one transaction.

**Blocked by:** 03.

- [ ] Edit a cell inline; set NULL or DEFAULT; add a row; mark a row for deletion
- [ ] Pending changes are highlighted, counted, and can be reverted per cell, row or all
- [ ] Review dialog shows the exact SQL before anything runs
- [ ] Apply honours Confirm writes
- [ ] A failing apply shows the database's error and keeps the edits
- [ ] A changed or vanished row is reported instead of overwritten
- [ ] A table without a usable key, and any Read-only Connection, is read only with the reason shown
- [ ] E2e: filter, edit, review, apply; a failing apply keeps edits; a read-only table cannot be edited
