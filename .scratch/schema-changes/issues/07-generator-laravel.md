# 07: Generator interface and Laravel Migration

Status: done

Spec: `.scratch/schema-changes/spec.md` (story 4).

**What to build:** plain SQL moves behind one generator interface. A Laravel generator writes a Migration with `up` and `down`. A format selector appears in the preview.

**Blocked by:** 06.

Decision: down is best-effort, lossy parts marked in a comment.

- [x] One generator interface; plain SQL is a generator
- [x] Laravel Migration generated for all change kinds
- [x] Down step marked lossy where data cannot be restored
- [ ] Generated PHP is valid and tested against the sample (the `php -l` test in `laravelMigration.test.ts` exists but is skipped where PHP is not installed; it has not been run yet, so this stays open)
