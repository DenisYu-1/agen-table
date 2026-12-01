# 14: Saved queries

Status: ready-for-agent

Spec: `.scratch/workbench/spec.md` (stories 20, 21). Design board: "Workbench · console, grid, assistant".

**What to build:** the user saves a query under a name, in the Project or only for themselves, and opens it into a Console.

**Blocked by:** 05.

- [ ] Saved queries are `.sql` files: `<project>/.agentable/queries/` (the Store's project folder name) or `queries/` in the data folder
- [ ] A name cannot write outside that folder, and an existing file is not overwritten without asking
- [ ] Saved queries are listed and open into a Console
- [ ] E2e per Engine: save and reopen a query
