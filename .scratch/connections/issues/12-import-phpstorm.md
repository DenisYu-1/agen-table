# 12: Import from PhpStorm

Status: ready-for-agent

Spec: `.scratch/connections/spec.md` (stories 22, 23)

**What to build:** the user imports the data sources of a PhpStorm project, reviewing them before saving.

**Blocked by:** 11.

- [ ] Reads `.idea/dataSources.xml` and the local user file, including SSH and TLS settings where they can be read
- [ ] Same review screen as 11; already-added entries marked
- [ ] Passwords are not read from the IDE
- [ ] Unsupported engines are listed as skipped, with the reason
- [ ] XML is untrusted input: no external entities
- [ ] Parser unit tests on fixture files
- [ ] No DBeaver or TablePlus import
