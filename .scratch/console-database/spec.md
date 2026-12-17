# Console: switch database

Status: ready-for-agent

Problem: a Console runs only on the Connection's saved (default) database. The user cannot switch to another
database of the same server.

- MySQL/MariaDB and PostgreSQL get a database picker in the Console toolbar. SQLite has none.
- The picker lists the server's databases the user may connect to (PostgreSQL: no templates, `datallowconn` and
  CONNECT privilege; MySQL: what `information_schema.schemata` shows, system ones left out unless current).
- Picking one opens the Console's session on that database (same mechanism for both Engines): the saved Connection is
  not changed, and password lookup, Tier and Read-only stay as the Connection's.
- Switching with an open transaction asks first, as closing does.
- The choice is kept with the Console tab (app and embedded `Console` part) and survives a reload. History shows the
  database that was actually used.
- Out of scope: the explorer still shows the Connection's own database.
