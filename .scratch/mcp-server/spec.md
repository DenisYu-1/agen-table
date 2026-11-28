Status: needs-triage

# MCP server with per-Connection AI access (outline)

Design board: "Settings · AI assistant & MCP". Prior art: Redis Deck `.scratch/mcp-server/SPEC.md` and its ADR 0005. Needs: workbench.

## Solution

`agentable --mcp` is a stdio MCP server started by the AI client. It works with the window closed. One-click install into Claude Code, Claude Desktop, Codex and Cursor, plus a manual snippet.

## User Stories

1. As a user, I want to set AI access per Connection: None, Schema only, Read-only or Read-write.
2. As a user, I want switches per Connection for "ask before writes" and "mask columns", and column name patterns to mask.
3. As a user, I want to turn each tool on or off globally.
4. As a user, I want a native approval dialog for a write (Deny by default and on timeout; Allow once; Allow for this session).
5. As a user, I want AI activity: client, tool, Connection, arguments, result, including blocked and denied calls.
6. As an AI client, I want to list Connections I may see, list and describe tables, sample rows, run read queries, explain, run saved queries, and propose writes and Migrations.

## Decisions so far

- AI access is separate from Confirm writes (as Redis Deck ADR 0005). A Read-only connection blocks every write.
- Defaults by Tier: local and test Read-write, staging Read-only, production None. "Ask before writes" starts on, and cannot be turned off on production.
- AI access is per install and not part of the Cross-check.
- Passwords and Connection secrets never appear in output. Results have row, size and time limits.
- Read-only is enforced twice: only single statements recognised as reads are accepted, and they run in a read-only session. Neither alone is enough (for example, MySQL DDL commits past a read-only transaction). Settings recommend a database user with read-only grants.
- **Known limit:** masking by column name cannot stop a query that derives values from a masked column (`substr(password, 1)`). It protects against accidents, not a hostile AI client. The UI must say so. Settle in triage whether queries touching masked columns in expressions are refused.

## Departures from the design

stdio only: no HTTP endpoint, token, connected-clients list or pending-requests queue (approval is the native dialog).

## Out of Scope

HTTP transport, connection management through MCP.
