# 02: Test connection

Status: ready-for-agent

Spec: `.scratch/connections/spec.md` (story 3)

**What to build:** from the New connection flow the user runs Test connection and sees each step (resolve, reach, sign in, server version) succeed or fail, so they know where it fails. A password can be typed for the test; it is not stored yet.

**Blocked by:** 01.

- [ ] One internal `Driver` interface with declared capabilities (schemas, triggers, events, routines, grants, TLS, SSH); no external plugin loading
- [ ] MySQL and MariaDB share one Driver (`mysql2`), PostgreSQL uses `pg`, SQLite uses `node:sqlite` in a worker
- [ ] No ABI-bound native module is added (ADR 0003)
- [ ] Each step is shown with its result; a failure names the step and the reason; a hanging server times out
- [ ] Steps that do not apply to an Engine (SQLite) are not shown as passed
- [ ] The typed password reaches no file and no log
- [ ] Server tests against real MySQL, MariaDB, PostgreSQL and SQLite, including wrong host, wrong port and wrong password
