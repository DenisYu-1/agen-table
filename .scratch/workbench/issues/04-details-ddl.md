# 04: Details panel with DDL; filter, refresh, collapse

Status: ready-for-agent

Spec: `.scratch/workbench/spec.md` (stories 3, 4). Design board: "Workbench · console, grid, assistant".

**What to build:** selecting an object shows its details and DDL; the tree can be filtered, refreshed and collapsed.

**Blocked by:** 03.

- [ ] The details panel shows the selected object, including its DDL
- [ ] Filter narrows the tree
- [ ] Refresh drops the cached introspection and reads again
- [ ] Collapse closes the tree
- [ ] Driver contract tests cover DDL on every Engine
