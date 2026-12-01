# 08: Transactions

Status: ready-for-human

Spec: `.scratch/workbench/spec.md` (stories 13, 14). Design board: "Workbench · console, grid, assistant".

**What to build:** the user chooses auto-commit or manual transaction mode, commits or rolls back, always sees when a transaction is open, and is warned before closing the tab or quitting with one.

**Blocked by:** 06.

- [x] Auto-commit and manual mode, with Commit and Rollback
- [x] "Transaction open" is visible, and also true when the user typed `BEGIN` or the Engine committed by itself
- [x] Closing a tab with an open transaction warns first
- [x] Quitting the Desktop app (and closing the browser page) with an open transaction warns first
- [x] Idle sessions are closed, never one with an open transaction
- [x] Driver contract tests cover transactions; e2e per Engine: manual rollback
