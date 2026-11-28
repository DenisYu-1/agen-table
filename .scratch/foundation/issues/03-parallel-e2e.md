# 03: Parallel e2e harness

Status: ready-for-human

Spec: `.scratch/foundation/spec.md`

**What to build:** Playwright runs with several workers, each fully isolated, proven by specs that run at the same time.

**Blocked by:** 02.

- [x] A worker fixture starts its own server on a free port with its own temp `dataDir` and `homeDir`
- [x] The replaceable `secrets` option exists, with an in-memory version used by tests (the real keychain comes with the connections spec)
- [x] No test can touch the real `~/.agentable/` or keychain
- [x] One environment variable sets the worker count
- [ ] CI has an `e2e` job running the same suite, uploading traces on failure
- [x] `pnpm check` includes e2e

Worker count: `AGENTABLE_E2E_WORKERS` (default 4). The `e2e` job is written and its command passes locally with `CI=1`; its box stays open until a run is seen on GitHub.
