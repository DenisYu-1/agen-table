# 14: Cross-check

Status: ready-for-agent

Spec: `.scratch/connections/spec.md` (stories 24, 25, 28, 29, 30). ADR 0002.

**What to build:** on launch and on demand the user is told how their Connections differ from another install's Store, and chooses for each difference: copy here, copy there, or keep different.

**Blocked by:** 05, 07, 09.

- [ ] Each install records its Store in `<home>/.agentable/stores.json` (store `id`, label, absolute data folder, project folder name, keychain service name), written atomically
- [ ] Missing or unreadable entries are skipped with a notice
- [ ] Matches by `id`, then by scope and name
- [ ] Compares Personal connections, and Project connections of Projects opened in this install
- [ ] Connections only: saved queries join with the workbench spec, which creates them
- [ ] Ids seen in both Stores are recorded, so a deletion is told apart from an addition; a deletion is shown as a difference and never applied by itself
- [ ] "Keep different" records both content hashes and asks again only after either side changes
- [ ] The other Store is untrusted input: schema-validated, nothing executed, key and certificate paths shown before first use
- [ ] Nothing is written to either Store without a choice by the user
- [ ] Copying a Connection copies its password keychain to keychain; it never reaches a file or the page
- [ ] Server tests with two instances sharing one temp home folder; e2e runs one round
