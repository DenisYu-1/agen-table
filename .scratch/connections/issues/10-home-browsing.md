# 10: Home browsing

Status: ready-for-agent

Spec: `.scratch/connections/spec.md` (story 8). Design board: "Home · connections".

**What to build:** on the home page the user searches, filters by Project and Tier, sees pinned and recent Connections, switches between cards and list, and sees the details of the selected one.

**Blocked by:** 07, 09.

- [ ] Search over name, host and Project; the top bar field and its shortcut work
- [ ] Project and Tier filters, combined with search
- [ ] Pin and unpin; recent means last tested (the workbench spec later updates it on connect)
- [ ] Pinned, recent and the cards/list choice are kept in the data folder, never in a Project file
- [ ] Details panel as in the design, without Redis cards or MCP badge
- [ ] E2e for search, filters, pin and view switch
