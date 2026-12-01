# 10: Home browsing

Status: ready-for-human

Spec: `.scratch/connections/spec.md` (story 8). Design board: "Home · connections".

**What to build:** on the home page the user searches, filters by Project and Tier, sees pinned and recent Connections, switches between cards and list, and sees the details of the selected one.

**Blocked by:** 07, 09.

- [x] Search over name, host and Project; the top bar field and its shortcut work
- [x] Project and Tier filters, combined with search
- [x] Pin and unpin; recent means last tested (the workbench spec later updates it on connect)
- [x] Pinned, recent and the cards/list choice are kept in the data folder, never in a Project file
- [x] Details panel as in the design, without Redis cards or MCP badge
- [x] E2e for search, filters, pin and view switch
