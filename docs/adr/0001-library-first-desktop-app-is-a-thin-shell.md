# Library first: the Desktop app is a thin shell over the Embedding API

Agentable is a framework-free Node request handler plus React components that take their data access, data folder and callbacks as inputs. The Desktop app starts that handler on 127.0.0.1 (random port and token) and loads the UI from it; UpsIDE mounts the same two pieces inside its own Module (UpsIDE ADR 0032). The library never names UpsIDE.

## Consequences

- Data goes over HTTP, never Electron IPC, even though the Desktop app could use IPC.
- Nothing in the library may depend on Electron: its server half also runs under plain system Node.

## Alternatives

- Electron-only app with IPC: simpler for the Desktop app, but UpsIDE could not embed it.
