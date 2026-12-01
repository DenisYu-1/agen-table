# 05: Console: run one statement

Status: ready-for-human

Spec: `.scratch/workbench/spec.md` (stories 6, 7 (part), 8 (highlighting), 10 (part)). Design board: "Workbench · console, grid, assistant".

**What to build:** the user opens several Consoles in tabs, each bound to a Connection and colored by it, writes SQL with highlighting for the Engine's dialect, runs the selection (or the whole text when it is one statement) with Cmd/Ctrl+Enter or Run, and sees the result with row count and time.

**Blocked by:** 02.

- [x] Editor is CodeMirror 6 with `@codemirror/lang-sql`
- [x] Each Console has its own database session, closed with its tab
- [x] NULL, big integers, decimals, binary and time zones keep their database meaning over the wire; they are not forced into JavaScript numbers or local dates
- [x] Columns keep their order and duplicate names
- [x] A write reports affected rows
- [x] A database error is shown with the database's message
- [x] A Read-only connection rejects writes from a Console
- [x] Confirm writes is not enforced yet (ticket 09)
- [x] Driver contract tests cover types on every Engine; e2e per Engine: run
