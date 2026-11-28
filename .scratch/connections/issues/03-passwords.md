# 03: Passwords in the keychain

Status: ready-for-human

Spec: `.scratch/connections/spec.md` (stories 10, 11, 12). ADR 0003.

**What to build:** the user saves a password with a Connection and it goes to the OS keychain, or chooses "ask every time". Without a keychain the app asks on each connect and says why.

**Blocked by:** 02.

- [x] The OS keychain (`@napi-rs/keyring`) is the default `secrets` of `createHandler`, under a service name belonging to this Store; it stays replaceable
- [x] "Ask every time" prompts on each connect and stores nothing
- [x] Where there is no keychain, the user is asked on each connect and told why; nothing is written to disk
- [x] A password is bound to the endpoint it was saved for (host, port, SSH host)
- [x] The API never returns a stored password to the page
- [x] Delete removes the keychain entry; duplicate behaves predictably with the password (tested)
- [x] Tests use the in-memory secret store, never the real keychain
- [x] E2e: create, test, save; the password appears in no written file
- [x] The Desktop app loads the keyring library when packaged
