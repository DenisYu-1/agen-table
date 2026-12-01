# 06: Paste a connection URL

Status: ready-for-human

Spec: `.scratch/connections/spec.md` (story 2)

**What to build:** the user pastes a connection URL, including a JDBC one, and the New connection form is filled. A password in the URL goes to the keychain.

**Blocked by:** 03.

- [x] MySQL, MariaDB, PostgreSQL and SQLite URLs, plain and JDBC forms
- [x] Percent-encoded user names and passwords are decoded
- [x] TLS parameters in the URL are mapped if 04 is done; unrecognised parameters are reported, not silently dropped
- [x] The password is removed from the visible URL, written to no file, and stored in the keychain on save
- [x] An unreadable or unsupported URL gives a clear message
- [x] Parser unit tests on fixtures, including hostile input
