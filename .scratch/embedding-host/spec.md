Status: needs-triage

# Embedding API for a host that lays out its own panels

> Amended 2026-12-16: the explorer has no details pane (the standalone app's and the embedded `Explorer`'s), and Table tabs have no DDL button or `onShowInExplorer`. Columns are edited from **Modify table…** in a table's context menu; DDL is had by **Copy DDL** (tables only). Stories that say otherwise are superseded.

> Amended 2026-12-05 by the host (Upside `.scratch/database-tabs/spec.md`): no `workbench` with its own tab strip (story 2). Export instead, sharing one client store: `Explorer` (tree, filter, toolbar, details pane, context menu), `TableTab`, `Console`, `ConnectionsDialog` (modal, list of drafts, General / SSH / SSL / Advanced, Test, Apply / OK). New inputs: `envFile` (the `.env` to import from), `onOpenConsole`, `onAskAgent(text)`, `onShowInExplorer`; `ConnectionsDialog` takes an optional `accessSection(connection)` slot that hides the library's own AI access and Masked column controls; Table tab and Console report unsaved work and offer a discard confirmation so the host can refuse a close.

Decisions: ADR 0001 (library first), ADR 0002 (separate Stores, Cross-check). Prior art: Redis Deck ADR 0007 and its `.scratch/redis-deck-embed/spec.md` (tools carry a Level; the host owns permissions). The library never names the host.

## Problem Statement

An Embedding host (an IDE) wants Agentable inside its own window, laid out like an IDE: a list of Connections, schemas and tables in a side panel, and Table tabs and Consoles in a center panel, each panel placed and sized by the host. It keeps one Project in view at a time, its own theme and its own folders. Today the Embedding API offers one `Agentable` component with its own home page, Project picker and layout; the Store's project folder must be one folder name; a Cross-check is offered at launch; and there is no release to pin.

## Solution

The Embedding API gains two components that share one client store, an explorer and a workbench, each fitting whatever box the host gives it; inputs for the current Project, a session key and the theme; a project folder given as a relative path; a switch for the launch Cross-check; later, MCP tools that carry a Level and no guards. The first GitHub Release carries the tarball.

## User Stories

1. As a host developer, I want an explorer component listing Connections, schemas and tables, so that I can put it in a side panel.
2. As a host developer, I want a workbench component holding Table tabs and Consoles, so that I can put it in a center panel.
3. As a host developer, I want the two components to share one client store I create, so that opening a table in the explorer opens its Table tab in the workbench even when they are mounted in different places.
4. As a host developer, I want an `onOpenTable` callback, so that I can bring the workbench into view when the user opens a table.
5. As a host developer, I want each component to fill the box I give it and own its own memory router and scoped CSS, so that it never touches my page's URL or styles.
6. As a host developer, I want to pass the current Project folder, so that the explorer shows that Project's Project connections plus all Personal connections, without the home page or a Project picker.
7. As a host developer, I want to change the current Project without remounting, so that switching what my user looks at is instant.
8. As a host developer, I want to pass no Project, so that only Personal connections are shown.
9. As a host developer, I want to pass a session key, so that open Table tabs and Consoles are kept per key and restored after a reload.
10. As a host developer, I want to pass the theme (light or dark), so that the components match my app.
11. As a host developer, I want `store.projectFolder` to accept a relative path such as `.host/modules/database`, so that Project connections live under my own metadata folder.
12. As a host developer, I want a relative path with `..`, an absolute path or an empty segment refused at `createHandler`, so that the Store never writes outside the Project.
13. As a host developer, I want to turn off the Cross-check at launch, so that my user is never interrupted when the app starts.
14. As a host developer, I want an API answer with the number of differences against the other Stores, so that I can show a quiet notice.
15. As a host developer, I want a component or call that opens the Cross-check review, so that my user decides each difference.
16. As a Desktop app user, I want my Store listed for another install's Cross-check only through `stores.json`, so that no other install writes my files.
17. As a host developer, I want the MCP tools exported from the same handler instance, so that they read the same Store with no lookup.
18. As a host developer, I want each tool to carry a Level (`browse` < `read` < `write` < `destructive`) and no AI access check, approval or logging in `run`, so that only my rules apply.
19. As a host developer, I want a write on a Read-only connection refused inside `run`, so that the strongest setting holds for every caller.
20. As a host developer, I want `connectionOf(args)` and `connectionInfo(id)` giving the Tier and `readOnly`, so that I can set default Levels per Tier.
21. As a host developer, I want rows returned as JSON objects keyed by column name, so that my redaction by key masks sensitive columns.
22. As a host developer, I want errors scrubbed of host, port, user and password, so that no secret reaches my logs or my agents.
23. As a host developer, I want results cut to bounded rows and sizes with `truncated: true`, so that one call cannot flood an agent's context.
24. As a host developer, I want zod as a peer dependency, so that my schemas and the library's use one copy.
25. As a host developer, I want an `agentable-<version>.tgz` attached to each GitHub Release, so that I can pin an exact version.
26. As a Desktop app user, I want the app to behave as before, so that the embedding changes cost me nothing.

## Implementation Decisions

- The Desktop app keeps using the `Agentable` component; it may be rebuilt on the two new components, but its behaviour does not change.
- The shared client store is created by the host with a factory taking `fetchJson`; both components take it as a prop.
- Options added to `createHandler`: launch Cross-check on or off (default on, as today); `store.projectFolder` as a relative path of one or more plain segments.
- Component inputs: `project` (folder or none), `sessionKey`, `theme`, `onOpenTable`.
- MCP tools (after the first release): the same definitions serve Agentable's own stdio MCP server through a wrapper holding its AI access, approvals and activity (as Redis Deck ADR 0007). The exported list is snapshot-tested (name, Level, input schema).
- Tier `test` is reported as is; the host maps it.

## Testing Decisions

- Server HTTP tests for the new options (relative project folder, refused paths, launch Cross-check off, difference count) with an in-memory secret store and a temp home folder.
- Component tests for the shared store (open in explorer, tab in workbench) and Project switching.
- Tool tests against the test engines with no gate; a snapshot of the tool list.
- The Desktop app's e2e stays green.

## Out of Scope

Host-side layout, host permissions and approval UI, host call logs, Connection sync without a Cross-check.
