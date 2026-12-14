# 13: Add to filter and Filter by this

Status: ready-for-agent

Spec: `.scratch/data-grid/spec.md` (stories 39-52).

**What to build:** narrow a table to the value in a cell from the cell menu, adding to the filter or replacing it.

**Blocked by:** 11.

- [ ] Both items show for a row read in a Table tab, also with an empty WHERE field; not for new rows or Console results
- [ ] The menu shows the condition once, above them, cut if long
- [ ] Filter by this replaces the WHERE text; Add to filter joins to what the field holds, applied or not, with `AND`
- [ ] What is there is put in brackets if it contains `OR`, `XOR` or `||`; an identical condition is not added twice; a different one on the same column is left
- [ ] Both run at once, keep ORDER BY, and ask first when there are Pending changes; keeping the changes leaves the rows as they are
- [ ] The database's error shows as it does for Apply, and the rows stay
- [ ] The value is the one read from the database, not an edit not yet applied; NULL gives `IS NULL`
- [ ] A UUID column's condition is a dashed UUID in the field and bytes in the query sent; no `UUID_TO_BIN`
- [ ] Dates and times are the exact value, numbers are bare (`NaN` and the like quoted), other binary is the Engine's hex literal, JSON and XML are compared as text
- [ ] Unit: the condition per Engine and type, and the joining of filters
- [ ] E2e, per Engine where literals differ: the clicked row is among the rows found for text, NULL, UUID, date, decimal and JSON; an existing `OR` keeps its meaning; the discard question
- [ ] Known limits are left as the spec says: single-precision floats, and a `--` comment at the end of the field
