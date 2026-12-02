# 06: Reload and pending-changes guard

Status: ready-for-human

Spec: `.scratch/data-grid/spec.md` (story 16).

**What to build:** reload the grid, and be warned before an action would lose pending changes.

**Blocked by:** 04.

- [ ] Reload re-reads the current page, filter and sort
- [ ] Reload, changing filter or sort, and closing the tab ask first when changes are pending
- [ ] E2e: pending change, reload, cancel keeps it, confirm drops it
