# 04: Details panel with DDL; filter, refresh, collapse

Status: ready-for-human

Spec: `.scratch/workbench/spec.md` (stories 3, 4). Design board: "Workbench · console, grid, assistant".

**What to build:** selecting an object shows its details and DDL; the tree can be filtered, refreshed and collapsed.

**Blocked by:** 03.

- [x] The details panel shows the selected object, including its DDL
- [x] Filter narrows the tree
- [x] Refresh drops the cached introspection and reads again
- [x] Collapse closes the tree
- [x] Driver contract tests cover DDL on every Engine
