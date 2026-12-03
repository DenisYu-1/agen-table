# 05: SQLite support with table rebuild

Status: done

Spec: `.scratch/schema-changes/spec.md` (decision: SQLite rebuild).

**What to build:** changes SQLite cannot `ALTER` become a visible table rebuild in the preview (create new, copy, drop, rename) and apply in one transaction.

**Blocked by:** 01, 03.

- [x] Preview shows the rebuild steps and flags it as a rebuild
- [x] Apply runs in one transaction; failure leaves the table unchanged
- [x] Data, indexes and constraints survive the rebuild
- [x] Tests cover each column and index change kind
