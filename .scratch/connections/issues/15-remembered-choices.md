# 15: Remembered Cross-check choices

Status: ready-for-human

Spec: `.scratch/connections/spec.md` (stories 26, 27, 29). ADR 0002.

**What to build:** the user can remember a choice (always take the newest, or never ask for this item), is still asked whenever a change would loosen safety, and can reset remembered choices.

**Blocked by:** 14.

- [x] "Take newest" uses `updatedAt`; "never ask" is per item
- [x] Turning Read-only connection off, weakening Confirm writes or lowering the Tier always asks, whatever was remembered
- [x] A deletion is never applied by a remembered choice
- [x] A remembered choice never sends a password to a changed endpoint
- [x] Remembered choices can be reset
- [x] Server tests cover each loosening case
