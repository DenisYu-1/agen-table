# Agentable

All-in-one database app: an Electron Desktop app and an embeddable library (used by UpsIDE). Apache-2.0. No code yet.

- Terms: `GLOSSARY.md`. Decisions: `docs/adr/`. Order of work: `docs/roadmap.md`.
- UI source of truth: `design/Database app design.html` (a bundled page; unpack its `__bundler/*` scripts to read it). Where a spec departs from the design, the spec says so and wins.
- Specs and issues are local markdown: `.scratch/<feature>/spec.md`, tickets in `.scratch/<feature>/issues/NN-slug.md` with a `Status:` line (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`).
- Do not commit unless asked.
