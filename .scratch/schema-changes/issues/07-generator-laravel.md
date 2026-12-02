# 07: Generator interface and Laravel Migration

Status: ready-for-agent

Spec: `.scratch/schema-changes/spec.md` (story 4).

**What to build:** plain SQL moves behind one generator interface. A Laravel generator writes a Migration with `up` and `down`. A format selector appears in the preview.

**Blocked by:** 06.

Decision: down is best-effort, lossy parts marked in a comment.

- [ ] One generator interface; plain SQL is a generator
- [ ] Laravel Migration generated for all change kinds
- [ ] Down step marked lossy where data cannot be restored
- [ ] Generated PHP is valid and tested against the sample
