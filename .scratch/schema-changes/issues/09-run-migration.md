# 09: Run the new Migration with the Project's command

Status: ready-for-agent

Spec: `.scratch/schema-changes/spec.md` (story 6).

**What to build:** the user stores a run command per Project (for example `./vendor/bin/sail artisan migrate`) in the data folder, never read from a committed Project file. After creating a Migration, the app offers to run it; the command is shown before it runs and its output is shown. Offered for `local` and `test` Tiers only.

**Blocked by:** 07.

- [ ] Command stored in the data folder only; a command in a Project file is ignored
- [ ] Command is shown and confirmed before every run
- [ ] Option hidden for other Tiers
- [ ] Output and exit code shown; failure is clear
