# 05: Export

Status: ready-for-human

Spec: `.scratch/data-grid/spec.md` (story 15).

**What to build:** export a table, filter or Console result as CSV, JSON, SQL INSERTs or Markdown. The server streams to a file; export is not limited to loaded rows.

**Blocked by:** 01.

- [ ] Table, filtered table and Console result can be exported in all four formats
- [ ] Streams from the server to the chosen file; memory stays flat on large tables
- [ ] CSV neutralizes spreadsheet formula injection, with an option to export raw
- [ ] Per-Engine tests cover NULL, decimals, JSON, binary and quoting in each format
