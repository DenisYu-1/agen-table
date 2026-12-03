# 07: UUID columns

Status: ready-for-human

Spec: `.scratch/data-grid/spec.md` (stories 17).

**What to build:** show `BINARY(16)` columns as UUIDs.

**Blocked by:** 04.

- [x] Only columns declared `BINARY(16)` (MySQL, MariaDB) are UUID columns; other binary stays hex; PostgreSQL `uuid` needs nothing
- [x] Bytes in plain order as 8-4-4-4-12, no swap
- [x] Grid cell and value panel show the UUID; the panel keeps the hex line
- [x] Copy gives the dashed UUID
- [x] Edit and new-row input accept a dashed UUID and still `0x` hex
- [x] Filter accepts a UUID literal
- [x] Export keeps raw bytes
- [x] Tests: UUID to bytes and back; E2e: edit a UUID cell, apply, read back
