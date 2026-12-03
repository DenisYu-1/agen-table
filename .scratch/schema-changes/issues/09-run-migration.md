# 09: Run the new Migration with the Project's command

Status: done

Spec: `.scratch/schema-changes/spec.md` (story 6).

**What to build:** the user stores a run command per Project (for example `./vendor/bin/sail artisan migrate`) in the data folder, never read from a committed Project file. After creating a Migration, the app offers to run it; the command is shown before it runs and its output is shown. Offered for `local` and `test` Tiers only.

**Blocked by:** 07.

- [x] Command stored in the data folder only; a command in a Project file is ignored
- [x] Command is shown and confirmed before every run
- [x] Option hidden for other Tiers
- [x] Output and exit code shown; failure is clear

**Decisions:** the command is kept in `<dataDir>/run-commands.json` (keyed by Project), no Project file is read for it. It is run with `spawn`, no shell: `argvOf` (shared) splits words and quotes and refuses `| & ; < > backtick ( ) $(` outside quotes, so the confirmed text is exactly what runs; a user who needs a pipe points the command at a script. The server also checks the Tier (`local`/`test`) and that the request holds the stored command. Cwd is the Project folder; 10 minute timeout; output cut at 200 kB.
