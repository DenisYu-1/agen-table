# 02: Apply SQL directly

Status: done

Spec: `.scratch/schema-changes/spec.md` (story 5).

**What to build:** an Apply button runs the previewed SQL, gated by the Tier's Confirm writes. The table tab and Explorer refresh afterwards. A failure leaves the form intact with the error shown.

**Blocked by:** 01.

- [x] Apply follows Confirm writes for the Tier
- [x] Table tab and Explorer show the new structure after success
- [x] On failure, the error is shown and pending changes stay
- [x] Per-Engine tests apply each change kind to a real table
