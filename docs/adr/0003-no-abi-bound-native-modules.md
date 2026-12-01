# No native modules tied to one Node ABI

The server half runs both inside Electron and under an embedding product's plain Node (ADR 0001). So SQLite (app history and the SQLite Driver) uses Node's built-in `node:sqlite`, and the OS keychain is reached through a Node-API library (`@napi-rs/keyring`), which loads in both without a rebuild. `better-sqlite3`, which Redis Deck uses, is rejected for this reason.

## Consequences

- The minimum Node and Electron versions are those that ship a usable `node:sqlite`.
- `node:sqlite` is synchronous: a slow query on a SQLite Connection would block the server, so the SQLite Driver runs it apart from the server's thread, in a process of its own (ADR 0004).
- Passwords live only in the OS keychain. Where there is none, the app asks on each connect and writes nothing to disk.
