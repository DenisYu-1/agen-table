# 05: Console: run one statement

Status: ready-for-agent

Spec: `.scratch/workbench/spec.md` (stories 6, 7 (part), 8 (highlighting), 10 (part)). Design board: "Workbench · console, grid, assistant".

**What to build:** the user opens several Consoles in tabs, each bound to a Connection and colored by it, writes SQL with highlighting for the Engine's dialect, runs the selection (or the whole text when it is one statement) with Cmd/Ctrl+Enter or Run, and sees the result with row count and time.

**Blocked by:** 02.

- [ ] Editor is CodeMirror 6 with `@codemirror/lang-sql`
- [ ] Each Console has its own database session, closed with its tab
- [ ] NULL, big integers, decimals, binary and time zones keep their database meaning over the wire; they are not forced into JavaScript numbers or local dates
- [ ] Columns keep their order and duplicate names
- [ ] A write reports affected rows
- [ ] A database error is shown with the database's message
- [ ] A Read-only connection rejects writes from a Console
- [ ] Confirm writes is not enforced yet (ticket 09)
- [ ] Driver contract tests cover types on every Engine; e2e per Engine: run
