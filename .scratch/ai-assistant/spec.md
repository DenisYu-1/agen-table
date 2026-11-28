Status: needs-triage

# AI assistant (outline)

Design boards: "Workbench" (assistant panel), "Settings · AI assistant & MCP". Prior art: Redis Deck's assistant. Needs: mcp-server.

## Solution

A chat panel (Cmd/Ctrl+J) that answers questions about the current Connection, shows the tools it called, offers queries to open in a Console, and shows writes as approval cards.

## User Stories

1. As a user, I want to use a Local agent CLI I already have (Claude Code, Codex, Gemini), an API key, or a Local model (Ollama).
2. As a user, I want to choose what context it gets: schema, sample rows, last result, history.
3. As a user, I want to see every tool call and the SQL it ran.
4. As a user, I want to approve or reject each write.
5. As a user, I want "ask about this" from a result, a table filter and the Modify table page.

## Decisions so far

- It uses the same tools, AI access, masking and AI activity as AI clients.
- API keys are kept in the OS keychain.
- It must be possible for an embedder to turn the assistant off (UpsIDE has its own Agents).

## Open

Chat persistence; which model providers an API key covers.
