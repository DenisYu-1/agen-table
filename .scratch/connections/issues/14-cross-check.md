# 14: Cross-check

Status: ready-for-human

Spec: `.scratch/connections/spec.md` (stories 24, 25, 28, 29, 30). ADR 0002.

**What to build:** on launch and on demand the user is told how their Connections differ from another install's Store, and chooses for each difference: copy here, copy there, or keep different.

**Blocked by:** 05, 07, 09.

- [x] Each install records its Store in `<home>/.agentable/stores.json` (store `id`, label, absolute data folder, project folder name, keychain service name), written atomically
- [x] Missing or unreadable entries are skipped with a notice
- [x] Matches by `id`, then by scope and name
- [x] Compares Personal connections, and Project connections of Projects opened in this install
- [x] Connections only: saved queries join with the workbench spec, which creates them
- [x] Ids seen in both Stores are recorded, so a deletion is told apart from an addition; a deletion is shown as a difference and never applied by itself
- [x] "Keep different" records both content hashes and asks again only after either side changes
- [x] The other Store is untrusted input: schema-validated, nothing executed, key and certificate paths shown before first use
- [x] Nothing is written to either Store without a choice by the user
- [x] Copying a Connection copies its password keychain to keychain; it never reaches a file or the page
- [x] Server tests with two instances sharing one temp home folder; e2e runs one round
