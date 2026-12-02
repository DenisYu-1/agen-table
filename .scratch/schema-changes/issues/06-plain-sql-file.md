# 06: Plain SQL file in the Project

Status: ready-for-agent

Spec: `.scratch/schema-changes/spec.md` (story 3).

**What to build:** Create file writes the previewed SQL into the Project, in a folder and with a filename pattern the user chooses (covers Flyway, golang-migrate, dbmate). The choice is stored per Project; the preview shows the resolved path. Model-first tools (Prisma, Django, Rails) get this output only.

**Blocked by:** 02.

- [ ] Folder and filename pattern (with timestamp/sequence tokens) are set and remembered per Project
- [ ] Preview shows the resolved path; file is created on confirm
- [ ] Existing file is never overwritten
- [ ] Tests cover patterns and path safety (stays inside the Project)
