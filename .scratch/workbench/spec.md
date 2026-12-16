Status: ready-for-agent

# Workbench: explorer, Console, history, saved queries

> Amended 2026-12-16: the explorer has no details pane (the standalone app's and the embedded `Explorer`'s), and Table tabs have no DDL button or `onShowInExplorer`. Columns are edited from **Modify table…** in a table's context menu; DDL is had by **Copy DDL** (tables only). Stories that say otherwise are superseded.

Design board: "Workbench · console, grid, assistant". Needs: connections.

## Problem Statement

With Connections saved, the user needs to see what is in a database and run SQL against it as comfortably as in PhpStorm.

## Solution

A workbench with an explorer tree and details, tabbed Consoles with results, plan and messages, query history and saved queries, and a quick "Go to" (Cmd/Ctrl+K).

## User Stories

Explorer
1. As a user, I want a tree of Connections, databases or schemas, tables, views, routines, events and users, showing only what the Engine has.
2. As a user, I want a table's columns, keys, foreign keys, indexes, checks and triggers.
3. As a user, I want a details panel for the selected object, including its DDL.
4. As a user, I want to filter the tree, refresh it and collapse it.
5. As a user, I want to connect and disconnect from the tree.

Console
6. As a user, I want several Consoles in tabs, each bound to a Connection and colored by it.
7. As a user, I want Cmd/Ctrl+Enter to run the statement under the cursor or the selection.
8. As a user, I want highlighting and completion of keywords, tables and columns for the Engine's dialect.
9. As a user, I want to cancel a running query.
10. As a user, I want results with row count and time, loaded in pages so a huge result does not freeze the app.
11. As a user, I want several statements to give several results, stopping at the first error with its position.
12. As a user, I want Explain to show the plan as a tree.
13. As a user, I want auto-commit or manual transaction mode, with Commit and Rollback and a visible "transaction open" state.
14. As a user, I want to be warned before closing a tab or quitting with an open transaction.
15. As a user, I want writes confirmed according to Confirm writes, with a row estimate where one can be had.
16. As a user, I want UPDATE or DELETE without WHERE to ask first, on every Tier.
17. As a user, I want to format SQL.
18. As a user, I want my open tabs and their text back after a restart.

History and saved queries
19. As a user, I want a searchable history of what ran, where, when, how long and with what result.
20. As a user, I want to save a query under a name, in the Project or only for me.
21. As a user, I want to open a history entry or saved query into a Console.

Navigation
22. As a user, I want Cmd/Ctrl+K to jump to a table, saved query or Connection.
23. As a user, I want to switch the current Connection from the top bar.

## Implementation Decisions

- Each Console has its own database session; sessions are closed with the tab and after idle time (never with an open transaction).
- Editor: CodeMirror 6 with `@codemirror/lang-sql` (built-in dialects and schema completion). UpsIDE uses Monaco; revisit if embedding shows it matters.
- Statement splitting and classification are dialect-aware (strings, comments, `DELIMITER`, dollar quotes). When a statement cannot be classified, it is treated as a write.
- Values keep their database meaning over the wire: NULL, big integers, decimals, binary and time zones are not forced into JavaScript numbers or local dates.
- Saved queries are `.sql` files: `<project>/.agentable/queries/` or `queries/` in the data folder. They take part in the Cross-check.
- History is SQLite in the data folder (schema changes are numbered migrations run at start), with a retention limit; it records the actor (`you` now; assistant and AI clients later). Statements that set passwords are redacted.
- Introspection goes through the Driver and is cached until refresh.

## Testing Decisions

- Driver contract tests: one suite run against every Engine (introspection, types, cancel, transactions, explain).
- Splitter and classifier: table-driven unit tests with hostile cases.
- E2e per Engine: browse, run, cancel, manual rollback, save and reopen a query.

## Out of Scope

Assistant panel, agent tab and MCP (specs 6–7); data grid editing (spec 4); editing users, routines or triggers; visual explain graphs.
