# 04: TLS modes

Status: ready-for-human

Spec: `.scratch/connections/spec.md` (story 16)

**What to build:** the user picks disable, prefer, require, verify CA or verify full for a server Connection, gives certificate and key paths where needed, and Test connection honors the choice.

**Blocked by:** 02.

- [x] All five modes work for MySQL, MariaDB and PostgreSQL; SQLite offers none
- [x] `require` and stricter never fall back to an unencrypted session
- [x] Verify CA rejects an unknown CA; verify full also rejects a wrong host name
- [ ] Test engines serve TLS with throwaway test certificates, locally and in CI (local verified; the CI step has not run yet)
- [x] Server tests cover each mode, including the rejections
- [x] Desktop app offers a native file picker through a component callback; elsewhere the path is typed
