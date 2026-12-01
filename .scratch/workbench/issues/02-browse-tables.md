# 02: Workbench shell: connect and browse tables

Status: ready-for-human

Spec: `.scratch/workbench/spec.md` (stories 1 (part), 5, 23). Design board: "Workbench · console, grid, assistant".

**What to build:** the user opens the workbench on a Connection, connects from the explorer tree (answering any password or host key question), sees its databases or schemas and tables, disconnects, and switches the current Connection from the top bar.

**Blocked by:** 01.

- [x] The tree lists Connections, then databases or schemas as the Engine has them, then tables
- [x] Connect and disconnect work from the tree, and a failure to connect is shown with its reason
- [x] Questions for passwords, passphrases, host keys and files to allow are asked as in Test connection
- [x] The top bar switches the current Connection, marked with its Tier and color
- [x] Introspection goes through the Driver and is cached
- [x] Driver contract suite is set up, run against all four Engines, and covers listing
- [x] E2e per Engine: connect and browse
