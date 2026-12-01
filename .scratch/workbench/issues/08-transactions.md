# 08: Transactions

Status: ready-for-agent

Spec: `.scratch/workbench/spec.md` (stories 13, 14). Design board: "Workbench · console, grid, assistant".

**What to build:** the user chooses auto-commit or manual transaction mode, commits or rolls back, always sees when a transaction is open, and is warned before closing the tab or quitting with one.

**Blocked by:** 06.

- [ ] Auto-commit and manual mode, with Commit and Rollback
- [ ] "Transaction open" is visible, and also true when the user typed `BEGIN` or the Engine committed by itself
- [ ] Closing a tab with an open transaction warns first
- [ ] Quitting the Desktop app (and closing the browser page) with an open transaction warns first
- [ ] Idle sessions are closed, never one with an open transaction
- [ ] Driver contract tests cover transactions; e2e per Engine: manual rollback
