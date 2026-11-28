# 15: Remembered Cross-check choices

Status: ready-for-agent

Spec: `.scratch/connections/spec.md` (stories 26, 27, 29). ADR 0002.

**What to build:** the user can remember a choice (always take the newest, or never ask for this item), is still asked whenever a change would loosen safety, and can reset remembered choices.

**Blocked by:** 14.

- [ ] "Take newest" uses `updatedAt`; "never ask" is per item
- [ ] Turning Read-only connection off, weakening Confirm writes or lowering the Tier always asks, whatever was remembered
- [ ] A deletion is never applied by a remembered choice
- [ ] A remembered choice never sends a password to a changed endpoint
- [ ] Remembered choices can be reset
- [ ] Server tests cover each loosening case
