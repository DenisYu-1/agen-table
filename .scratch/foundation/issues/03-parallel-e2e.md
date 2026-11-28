# 03: Parallel e2e harness

Status: ready-for-agent

Spec: `.scratch/foundation/spec.md`

**What to build:** Playwright runs with several workers, each fully isolated, proven by specs that run at the same time.

**Blocked by:** 02.

- [ ] A worker fixture starts its own server on a free port with its own temp `dataDir` and `homeDir`
- [ ] The replaceable `secrets` option exists, with an in-memory version used by tests (the real keychain comes with the connections spec)
- [ ] No test can touch the real `~/.agentable/` or keychain
- [ ] One environment variable sets the worker count
- [ ] CI has an `e2e` job running the same suite, uploading traces on failure
- [ ] `pnpm check` includes e2e
