# Agentable

An all-in-one application for working with databases, also usable as a part of another product.

## Language

### Connections

**Connection**:
A saved definition of one database server or file (engine, where it is, how to sign in, and the database it opens by default). A Console may run on another database of the same server. It never contains the password itself.
_Avoid_: Data source, datasource, server, profile

**System tunnel**:
An SSH tunnel made by running the computer's own `ssh` program, so the user's `~/.ssh/config`, bastion hosts and hardware keys apply as in their terminal. The alternative is the built-in tunnel, where Agentable signs in itself.
_Avoid_: ssh mode, native ssh

**Engine**:
The kind of database a Connection points at: MySQL, MariaDB, PostgreSQL or SQLite.
_Avoid_: Database type, vendor

**Driver**:
The part of Agentable that knows how to work with one Engine.
_Avoid_: Plugin, adapter

**Project**:
A folder on disk whose Connections belong together.
_Avoid_: Workspace, repo

**Project connection**:
A Connection saved in a Project, meant to be committed and shared with others.

**Personal connection**:
A Connection saved only on this machine, belonging to no Project.
_Avoid_: Local connection (`local` is a Tier)

**Tier**:
A label on a Connection saying how dangerous it is: `local`, `test`, `staging` or `production`.
_Avoid_: Environment, env, stage

**Read-only connection**:
A Connection that rejects every write and every schema change, from everyone.
_Avoid_: Locked, protected

**Confirm writes**:
A Connection setting saying when a person must confirm their own write: never, outside transactions, or always.
_Avoid_: Safe mode

### Stores

**Store**:
The Connections and saved queries that one install keeps. Each install has its own.
_Avoid_: Config, profile

**Cross-check**:
Comparing this install's Store with another install's Store and asking the user what to do with each difference.
_Avoid_: Sync (alone: nothing is synced without a Cross-check)

### Work

**Console**:
An editor where the user writes and runs SQL against one Connection.
_Avoid_: Query tab, scratch

**History**:
The record of the statements run in Consoles: what, where, when, how long, with what result and by whom.
_Avoid_: Log, audit log

**Saved query**:
A named SQL file the user can run again.
_Avoid_: Snippet, bookmark

**Grid**:
The table of rows that shows a table's rows or a Console's result. In a table it can be edited; in a Console it is read only.
_Avoid_: Data table, spreadsheet

**Current row**:
The row of a Grid that holds the cursor. All of it is highlighted, but only the selected cells are copied or changed.
_Avoid_: Selected row, active row

**UUID column**:
A `BINARY(16)` column. The Grid shows its bytes as a UUID in the usual dashed form, in plain byte order.
_Avoid_: GUID column, binary id

**Table tab**:
A tab that shows one table of a Connection in a Grid, with its filter and sort, and where its rows are changed.
_Avoid_: Data editor, table view

**Hidden column**:
A column the user chose not to draw in a Table tab's Grid. Its data is still read and still works in WHERE, ORDER BY and completion; Copy and Export leave it out, and Pending changes, foreign-key follow and Ask agent ignore the hiding. Kept with the Table tab.
_Avoid_: Masked column (that one keeps values from AI clients)

**Pending changes**:
The edits, new rows and deletions made in a Table tab's Grid and not yet applied. They are applied together in one transaction, or not at all.
_Avoid_: Draft, dirty rows

**Review**:
Reading the SQL of the Pending changes before they are applied.
_Avoid_: Preview, diff

**Export**:
Writing the rows of a table, or of a result, to a file in a chosen format.
_Avoid_: Dump, download

**Migration**:
A file in a Project that changes a database's structure when run.

### AI

**AI client**:
An external AI program (Claude Code, Claude Desktop, Codex, Cursor) that uses Agentable's Connections through MCP.
_Avoid_: Agent, integration

**AI assistant**:
The chat built into Agentable that works through the same tools as AI clients.
_Avoid_: Agent, bot, copilot

**AI access**:
Per-Connection rules for what AI clients and the AI assistant may see and do.
_Avoid_: Permissions, policy

**AI activity**:
The record of calls AI clients and the AI assistant made or attempted.
_Avoid_: Audit log

**Masked column**:
A column whose values AI clients and the AI assistant do not receive.
_Avoid_: Hidden field, secret column

### Product

**Desktop app**:
Agentable installed and run as a regular program on the user's computer.
_Avoid_: Standalone, client

**Embedding API**:
The generic surface Agentable exports so another product can show it inside itself.
_Avoid_: Plugin API, SDK
