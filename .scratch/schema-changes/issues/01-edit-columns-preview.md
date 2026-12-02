# 01: Edit columns, see pending SQL

Status: done

Spec: `.scratch/schema-changes/spec.md` (story 1).

**What to build:** Table details gets an Edit form. The user adds, renames, changes and removes columns; changed rows are marked and discardable. A preview shows the plain SQL for the Engine (MySQL, MariaDB, PostgreSQL). Nothing is applied yet.

**Blocked by:** None (can start immediately).

- [x] Add, rename, change type/null/default and remove column, each marked as pending
- [x] Each pending change can be discarded; discard all resets the form
- [x] Preview shows correct SQL per Engine
- [x] Per-Engine tests cover each column change kind
