# Agentable

An all-in-one database app: a desktop app for macOS and Linux, and a library that other products can embed.

It is at the start: the app opens its shell with light, dark and system themes, and has no database features yet. What comes next is in [docs/roadmap.md](docs/roadmap.md).

## Install

Download from [GitHub Releases](https://github.com/DenisYu-1/agen-table/releases). Each release's notes explain the first launch ([the same text](.github/release-install.md)). The app keeps its files in `~/.agentable/`.

## Embed

Each release carries `agentable-<version>.tgz`:

- `agentable/server`: `createHandler(options)`, a `(req, res, next)` handler for the `/api/` paths, with `close()`. Strip your own path prefix from `req.url` before calling it.
- `agentable/react`: the `Agentable` component and `createFetchJson(token, prefix)`. React 19 comes from your program.
  A host that lays out its own panels uses the parts instead, sharing one `createAgentableStore(fetchJson)`: `Explorer`, `TableTab` and `Console`, each taking `store`, `project`, `sessionKey` and `theme`. The store's `hasUnsavedWork` and `confirmDiscard` (both async: a tab not mounted since the page loaded is answered from what the server kept of it) and `forget` (by session key and tab id) guard closing a tab; unsaved work is Pending changes, a Console's open transaction, or its SQL when it is not empty and not as last saved as a Saved query. The `Explorer` opens the `ConnectionsDialog` (also exported) from New, Properties and its context menu; give it `envFile` (the `.env` that New › Import from .env reads) and `accessSection(connection)` (rendered in the dialog's General section in place of the library's own agent controls; `connection.setDraft({ value, apply })` makes the section's change a draft of the dialog's, saved by `apply({ id, project })` on Apply or OK after the Connection, dropped on Cancel), and `crossCheck` to compare with other installs' Stores when it mounts and tell of differences in one line with a Review button (nothing shows when there are none). `createHandler` takes `store.projectFolder` as a relative path such as `.host/modules/database`, `launchCrossCheck: false`, and `allowProject(folder)`, which may refuse (403) a folder the host does not let be opened as a Project.
  `handler.mcp` holds the tools to lend an AI client: `tools` (`db_connections`, `db_describe`, `db_query`, `db_execute`, each with a `name`, `description`, `level`, zod-shape `inputSchema` and `run(args, { project, signal })`), `connectionOf(args)` and `connectionInfo(id, { project })` (Tier and `readOnly`). They check no permission and log nothing: that is yours. A tool with `levelFor(args, { project })` (`db_execute`) may need more than its `level` for one call: ask it, and use the higher of the two. `project` is the caller's Project folder; only its Connections and the Personal ones are reached. The tools run nothing that a Project's file says to: its `runOnConnect` is skipped, and they refuse a Project connection with `sshPath`, or, with system ssh, an `sshHost` that is not a plain host name or alias. `toolTimeoutMs` bounds a call (default 50 s). zod 4 comes from your program.
- `agentable/style.css`: import it once.

## Develop

Needs Node 22.16 or later, pnpm, Docker and Google Chrome.

```sh
pnpm install
pnpm dev          # the UI in a browser
pnpm desktop      # the desktop app
pnpm engines:up   # the test databases
pnpm check        # what CI runs
pnpm --filter @agentable/desktop dist   # an installer for this machine, in packages/desktop/dist-electron/
```

## License

[Apache-2.0](LICENSE). The bundled fonts (Barlow, Barlow Condensed, JetBrains Mono) are under the SIL Open Font License; its text is shipped with every build.
