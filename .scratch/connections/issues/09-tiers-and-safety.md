# 09: Tier, color and safety settings

Status: ready-for-agent

Spec: `.scratch/connections/spec.md` (stories 17–20)

**What to build:** the user gives each Connection a Tier and a color, gets sensible safety defaults per Tier, sees production marked unmistakably, and a Read-only connection rejects writes.

**Blocked by:** 04.

- [ ] Tier (`local`, `test`, `staging`, `production`) and color are saved and shown wherever the Connection is in use
- [ ] Production defaults: Read-only connection on, Confirm writes always, TLS verify full
- [ ] Defaults for the other Tiers are defined in one place; changing Tier does not silently loosen what the user set
- [ ] Production Connections are marked by more than color (accessible)
- [ ] Confirm writes (never, outside transactions, always) is saved; the workbench spec enforces it
- [ ] Read-only connection is enforced by the server with a read-only session or file open on the Engine, in addition to refusing write statements
- [ ] No UI runs SQL yet, so server tests prove writes and schema changes are rejected on all four Engines
