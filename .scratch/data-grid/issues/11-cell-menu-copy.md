# 11: Cell menu with Copy

Status: ready-for-agent

Spec: `.scratch/data-grid/spec.md` (stories 27-31, and 38 for Copy).

**What to build:** a right-click on a cell opens a menu, in Table tabs and Console results, with Copy as its first item.

**Blocked by:** None (can start immediately). It changes the same Grid as 10: do them one after the other.

- [ ] A right-click on a cell opens the menu in place of the browser's own, on rows read and on new rows
- [ ] It moves the cursor to the cell; inside a selected range it keeps the range
- [ ] Copy writes the cell or the range, the same text as Ctrl/Cmd+C
- [ ] The menu opens, moves and chooses by keyboard, has menu roles, and gives the focus back to the Grid when it closes
- [ ] Escape, a click elsewhere and scrolling close it; it stays inside the window at the edges
- [ ] It looks like the existing menus; no menu library is added
- [ ] A cell being typed into keeps the browser's own menu
- [ ] The Desktop app allows the clipboard for its own page's origin only, and still refuses every other permission
- [ ] E2e: copy a cell and a range from the menu, in a Table tab and in a Console result; close by Escape
- [ ] Desktop suite: the permissions test expects the clipboard allowed and all else denied; Copy from the menu works
