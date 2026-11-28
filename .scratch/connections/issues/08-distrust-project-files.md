# 08: Ask before trusting a changed Project file

Status: ready-for-agent

Spec: `.scratch/connections/spec.md` (Implementation Decisions: untrusted input, password bound to endpoint)

**What to build:** when a pulled Project file points a Connection somewhere new, or names a key or certificate file, the user is shown it and decides before anything is used or sent.

**Blocked by:** 04, 05, 07.

- [ ] If a Project connection's host, port or SSH host differs from what the stored password was saved for, the app asks before sending it there
- [ ] The same holds for a stored SSH password or key passphrase
- [ ] A key or certificate path from a Project file is shown before first use; a changed path is shown again
- [ ] Declining sends nothing and reads no file
- [ ] The decision is enforced by the server, not only by the page
- [ ] Server tests: edit the file on disk, then try to connect
