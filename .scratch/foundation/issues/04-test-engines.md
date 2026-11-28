# 04: Test engines with a database per worker

Status: ready-for-human

Spec: `.scratch/foundation/spec.md`

**What to build:** MySQL, MariaDB and PostgreSQL run once for tests, locally and in CI, and every test worker gets its own database on each, plus its own SQLite file.

**Blocked by:** 03.

- [x] `docker compose` file with non-default host ports; one documented command starts it
- [ ] CI provides the same engines as service containers to the `unit` and `e2e` jobs
- [x] Each worker creates and drops `e2e_w<index>_<run>`; two runs on one machine do not collide
- [x] A test proves every worker can write and read its own database on all four Engines
- [x] A clear failure message when the containers are not running

Start command: `pnpm engines:up` (compose project `agentable-test`). The worker fixture is `databases` in `e2e/fixtures.ts`; Vitest tests call `createWorkerDatabases` from `test/engines.ts`. The CI service containers are written and match `compose.yaml`; their box stays open until a run is seen on GitHub.
