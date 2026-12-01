# 12: Import from PhpStorm

Status: ready-for-human

Spec: `.scratch/connections/spec.md` (stories 22, 23)

**What to build:** the user imports the data sources of a PhpStorm project, reviewing them before saving.

**Blocked by:** 11.

- [x] Reads `.idea/dataSources.xml` and the local user file, including SSH and TLS settings where they can be read
- [x] Same review screen as 11; already-added entries marked
- [x] Passwords are not read from the IDE
- [x] Unsupported engines are listed as skipped, with the reason
- [x] XML is untrusted input: no external entities
- [x] Parser unit tests on fixture files
- [x] No DBeaver or TablePlus import

To check by hand: the fixtures follow the IDE file format as known, not an export from a real PhpStorm. Import a real project with SSH and TLS data sources. SSH settings are read only from the Project's `.idea/sshConfigs.xml`; a tunnel kept in the IDE's own settings is offered without it, with a note.
