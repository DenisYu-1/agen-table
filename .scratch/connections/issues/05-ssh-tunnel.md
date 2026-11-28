# 05: SSH tunnel and host keys

Status: ready-for-agent

Spec: `.scratch/connections/spec.md` (stories 14, 15)

**What to build:** the user reaches a database through an SSH tunnel signed in with a key file, the SSH agent or a password. Test connection shows the tunnel step. An unknown or changed host key is shown and the user decides.

**Blocked by:** 03.

- [ ] Uses the `ssh2` library, not the system `ssh` binary
- [ ] Key file (with passphrase), SSH agent and password all work; passphrase and password follow the keychain rules of 03
- [ ] An unknown host key is shown with its fingerprint; nothing is sent until the user accepts
- [ ] A changed host key is shown as changed and never accepted by itself
- [ ] Tunnels are closed after the test and when the handler closes
- [ ] An SSH container joins the test engines, locally and in CI; tunnel test runs against it
