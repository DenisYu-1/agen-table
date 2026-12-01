# 03: Explorer: all objects and table structure

Status: ready-for-human

Spec: `.scratch/workbench/spec.md` (stories 1, 2). Design board: "Workbench · console, grid, assistant".

**What to build:** the tree also shows views, routines, events and users where the Engine has them, and a table opens into its columns, keys, foreign keys, indexes, checks and triggers.

**Blocked by:** 02.

- [x] Only what the Engine has is shown, driven by Driver capabilities
- [x] A table shows columns with types, keys, foreign keys, indexes, checks and triggers
- [x] Missing rights to list something (such as users) is reported in place, and the rest of the tree still works
- [x] Driver contract tests cover each kind of object on every Engine that has it
