# SQLite runs in a child process

A running query must be cancellable. `node:sqlite` is synchronous and offers neither `interrupt()` nor a progress handler, and ending a worker thread does not end a step of SQLite that is running: the thread lives until the step does, and the process cannot exit meanwhile. So each SQLite session is a child process (`process.execPath`, with `ELECTRON_RUN_AS_NODE` for Electron), spoken to over Node's IPC.

Cancel asks first: between the rows of a result the child stops by itself and the session is kept. A statement that does not stop in half a second is inside one long step, and the process is killed. SQLite takes back what the statement had not committed.

## Consequences

- Cancelling a long step ends the session: temporary tables and an open manual transaction are lost, and the Console says so. The next run opens a new session.
- A session takes about 100 ms longer to open, and costs a process.
- A host that embeds the library under Electron must not have switched off the `runAsNode` fuse.
- If the server is killed outright while a step runs, the child goes on until the step ends.
