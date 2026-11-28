# 01: Walking skeleton

Status: ready-for-human

Spec: `.scratch/foundation/spec.md`

**What to build:** `pnpm dev` opens a page in the browser that shows one answer (name and version) fetched from the server's `createHandler`, protected as the spec says. The monorepo, its checks and the first server test exist.

**Blocked by:** None (can start immediately).

- [x] pnpm workspaces `shared`, `server`, `app`, strict TypeScript, a `.gitignore`
- [x] `createHandler(options)` returns a `(req, res, next)` handler and `close()`; the library reads no environment variables
- [x] The dev server binds 127.0.0.1; a request without the token, or with a foreign `Origin`, is refused (tested over real HTTP)
- [x] The page shows the server's answer using the shared API contract
- [x] `pnpm check` runs lint, typecheck, dependency-cruiser rules (app never imports server, shared imports neither, no Electron in server or app) and Vitest
- [x] `CLAUDE.md` lists the commands
