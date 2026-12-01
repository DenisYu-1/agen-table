# 11: Import from `.env` and test configuration

Status: ready-for-human

Spec: `.scratch/connections/spec.md` (stories 21, 23)

**What to build:** Connections found in a Project's `.env` (`DB_*`, `DATABASE_URL`) and test configuration are offered on a review screen and saved only when the user accepts.

**Blocked by:** 07.

- [x] Reads `DB_*` and `DATABASE_URL`, and the Project's test configuration
- [x] Nothing is saved until accepted; each entry can be accepted or skipped and stored in the Project or only on this machine
- [x] Accepted passwords go to the keychain, never to a file; they are not sent to the page for display
- [x] Already-added entries are marked
- [x] Files are parsed as data only; nothing is executed and variables are not read from the server's environment
- [x] Parser unit tests on fixture files
