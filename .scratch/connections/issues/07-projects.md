# 07: Projects and Project connections

Status: ready-for-human

Spec: `.scratch/connections/spec.md` (stories 6, 7, 13)

**What to build:** the user opens a Project folder and sees its Project connections, chooses whether a Connection is stored in the Project or only on this machine, and a teammate who pulled the Project is asked once for the missing password.

**Blocked by:** 03.

- [x] Project connections live in `datasources.json` in the Store's project folder inside the Project (`.agentable/` for the Desktop app), same schema as Personal connections
- [x] No password, and nothing specific to this machine or user, is written into the Project file
- [x] Opened Projects are remembered in the data folder
- [x] The Project file is untrusted input: schema-validated, nothing in it is executed, unknown fields preserved
- [x] A missing password is asked for once, then kept in the keychain
- [x] Desktop app offers a native folder picker through a component callback; elsewhere the path is typed
- [x] A missing Project folder or broken file is reported, not fatal
