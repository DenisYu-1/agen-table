# 10: Current row

Status: ready-for-agent

Spec: `.scratch/data-grid/spec.md` (stories 20-26).

**What to build:** highlight the whole row that holds the cursor, and keep it highlighted after a foreign key is followed from it.

**Blocked by:** None (can start immediately).

- [x] A click on a cell highlights its whole row, in Table tabs and Console results, with the clicked cell still marked inside it
- [x] The highlight follows the cursor when it moves by keyboard, and shows on a new row too
- [x] With a range over several rows, only the cursor's row is the Current row
- [x] Copy, ranges, dragging and keys are unchanged: a click and Ctrl/Cmd+C copies one cell
- [x] After a foreign key is followed by icon, Ctrl/Cmd+click or the value panel, the row it was followed from is highlighted on return; the row landed on is not made current
- [x] A new filter or sort clears the highlight, the selection and the cell the edit toolbar acts on
- [x] Reload and switching tabs keep all three
- [x] E2e: highlight after a click and after keys, after following and coming back, kept by Reload, cleared by a filter and by a sort
