# 04: Impact warnings

Status: done

Spec: `.scratch/schema-changes/spec.md` (story 2).

**What to build:** the preview flags a table rebuild or lock per Engine, and data loss (drop column, narrowing a type, NOT NULL on a column with NULLs). Apply asks for extra confirmation on data loss.

**Blocked by:** 01, 03.

- [x] Preview lists impact per change, per Engine
- [x] Data-loss changes require an extra confirmation to apply
- [x] Tests cover each impact kind
