# 08: Date and time picker

Status: ready-for-human

Spec: `.scratch/data-grid/spec.md` (stories 18).

**What to build:** a native picker when editing date and time cells.

**Blocked by:** 04.

- [x] `DATE` uses `<input type="date">`; `DATETIME` and `TIMESTAMP` without a time zone use `datetime-local`; no picker library
- [x] `TIME` and `timestamptz` stay plain text
- [x] Seconds kept, and fractions kept where the column has them
- [x] A cell whose value does not parse (such as `0000-00-00`) falls back to the text input
- [x] The picker only fills in the text; an untouched value is never rewritten
- [x] E2e: pick a datetime, review shows the SQL, apply
