# 06: Several statements

Status: ready-for-human

Spec: `.scratch/workbench/spec.md` (stories 7, 11). Design board: "Workbench · console, grid, assistant".

**What to build:** Cmd/Ctrl+Enter runs the statement under the cursor or the selection; several statements give several results, stopping at the first error with its position. A messages view lists what ran.

**Blocked by:** 05.

- [x] Splitting and classification are dialect-aware: strings, comments, `DELIMITER`, dollar quotes
- [x] A statement that cannot be classified is treated as a write
- [x] The Read-only check and the splitter do not disagree about what a statement is
- [x] Each statement's result is shown; the first error stops the run and points at its position
- [x] Table-driven unit tests for splitter and classifier with hostile cases
