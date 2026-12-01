# 01: Prefactor: open a session for a saved Connection

Status: ready-for-agent

Spec: `.scratch/workbench/spec.md` (stories none (refactor)). Design board: "Workbench · console, grid, assistant".

**What to build:** everything needed to get from a saved Connection to an open session (password, SSH secret, passphrase, host key, allowing files named by a Project, tunnel) becomes one path that Test connection uses and that the workbench can use too. The user sees no change.

**Blocked by:** None (can start immediately).

- [ ] Test connection goes through the shared path
- [ ] The path answers with a session, or with what the user has to be asked for
- [ ] A session opened this way stays open until closed, and its tunnel closes with it and when the handler closes
- [ ] The time limit for signing in does not become a limit on how long a later query may run
- [ ] Existing server tests and e2e pass without changed expectations
