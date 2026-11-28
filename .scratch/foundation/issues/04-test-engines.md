# 04: Test engines with a database per worker

Status: ready-for-agent

Spec: `.scratch/foundation/spec.md`

**What to build:** MySQL, MariaDB and PostgreSQL run once for tests, locally and in CI, and every test worker gets its own database on each, plus its own SQLite file.

**Blocked by:** 03.

- [ ] `docker compose` file with non-default host ports; one documented command starts it
- [ ] CI provides the same engines as service containers to the `unit` and `e2e` jobs
- [ ] Each worker creates and drops `e2e_w<index>_<run>`; two runs on one machine do not collide
- [ ] A test proves every worker can write and read its own database on all four Engines
- [ ] A clear failure message when the containers are not running
