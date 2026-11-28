# 03: Passwords in the keychain

Status: ready-for-agent

Spec: `.scratch/connections/spec.md` (stories 10, 11, 12). ADR 0003.

**What to build:** the user saves a password with a Connection and it goes to the OS keychain, or chooses "ask every time". Without a keychain the app asks on each connect and says why.

**Blocked by:** 02.

- [ ] The OS keychain (`@napi-rs/keyring`) is the default `secrets` of `createHandler`, under a service name belonging to this Store; it stays replaceable
- [ ] "Ask every time" prompts on each connect and stores nothing
- [ ] Where there is no keychain, the user is asked on each connect and told why; nothing is written to disk
- [ ] A password is bound to the endpoint it was saved for (host, port, SSH host)
- [ ] The API never returns a stored password to the page
- [ ] Delete removes the keychain entry; duplicate behaves predictably with the password (tested)
- [ ] Tests use the in-memory secret store, never the real keychain
- [ ] E2e: create, test, save; the password appears in no written file
- [ ] The Desktop app loads the keyring library when packaged
