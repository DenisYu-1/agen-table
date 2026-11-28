# 06: Paste a connection URL

Status: ready-for-agent

Spec: `.scratch/connections/spec.md` (story 2)

**What to build:** the user pastes a connection URL, including a JDBC one, and the New connection form is filled. A password in the URL goes to the keychain.

**Blocked by:** 03.

- [ ] MySQL, MariaDB, PostgreSQL and SQLite URLs, plain and JDBC forms
- [ ] Percent-encoded user names and passwords are decoded
- [ ] TLS parameters in the URL are mapped if 04 is done; unrecognised parameters are reported, not silently dropped
- [ ] The password is removed from the visible URL, written to no file, and stored in the keychain on save
- [ ] An unreadable or unsupported URL gives a clear message
- [ ] Parser unit tests on fixtures, including hostile input
