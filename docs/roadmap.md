# Roadmap

Goal: no other app is needed to work with databases. Specs are built in this order.

| # | Spec | Detail |
|---|------|--------|
| 1 | `.scratch/foundation/spec.md` | full |
| 2 | `.scratch/connections/spec.md` | full |
| 3 | `.scratch/workbench/spec.md` | full |
| 4 | `.scratch/data-grid/spec.md` | full |
| 5 | `.scratch/schema-changes/spec.md` | outline |
| 6 | `.scratch/mcp-server/spec.md` | outline |
| 7 | `.scratch/ai-assistant/spec.md` | outline |

**First milestone (1–4):** the maintainer stops opening PhpStorm's database tool for daily work.

Outlines 5–7 are revisited after 1–4 have been used.

## Backlog (no spec yet)

Data and schema
- CSV/JSON/SQL import; dump and restore
- ER diagrams
- Visual explain (graphical plan)
- Schema diff and data diff between two databases
- Moving data between engines
- Migration status, run and rollback pages
- More migration generators (Knex, TypeORM, others on demand)
- Creating and editing tables from scratch, views, routines, triggers, events
- Users and grants editing; process list and server status
- SQL notebooks, charts from results

Engines and extension
- SQL Server, DuckDB, ClickHouse, Oracle and others
- Driver plugins loaded from outside the app (install UI, public API)
- Handing Redis Connections to Redis Deck

Connections and product
- Import from DBeaver and TablePlus
- Cross-machine sync
- MCP over local HTTP (connected clients list, pending requests panel)
- Auto-update, code signing and notarization, Windows

Elsewhere
- UpsIDE's database Module (adapter lives in the UpsIDE repo, per its ADR 0032)
