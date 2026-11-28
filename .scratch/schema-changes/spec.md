Status: needs-triage

# Schema changes: modify table into SQL or a Migration (outline)

Design board: "Modify table → migration". Needs: workbench. Revisit after specs 1–4 are in use.

## Solution

Edit a table's columns and indexes in a form, see the pending changes, preview them as SQL or a Migration, then create the file in the Project or apply the SQL.

## User Stories

1. As a user, I want to add, rename, change and remove columns and indexes, with changes marked and discardable.
2. As a user, I want to see the impact before applying (table rebuild or lock, data loss).
3. As a user, I want plain SQL for any Project, with a folder and filename pattern I choose (covers Flyway, golang-migrate, dbmate).
4. As a user, I want a Laravel or Doctrine Migration.
5. As a user, I want to apply the SQL directly, with confirmation according to Confirm writes.
6. As a user, I want to optionally run the new Migration with my Project's own command, shown to me before it runs.

## Decisions so far

- One generator interface; a new format is one new generator. Plain SQL, Laravel, Doctrine first.
- Model-first tools (Prisma, Django, Rails) get SQL only: their model files are the source of truth.
- Running a Migration uses the tool's own command (for example `./vendor/bin/sail artisan migrate`), so its bookkeeping stays right. The command is stored in the data folder, never read from a committed Project file.
- Optional run is offered for `local` and `test` Tiers only.
- SQLite changes it cannot `ALTER` are done by table rebuild, shown in the preview.

## Open

- Foreign key and trigger editing (the design lists them; editing them is not settled).
- Generating a down step that cannot restore dropped data.

## Out of Scope

Migration status and rollback pages, schema diff between databases, creating tables from scratch.
