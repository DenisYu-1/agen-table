# Each install keeps its own Store; a Cross-check reconciles them

The Desktop app and an embedding product each keep their own Connections and saved queries, in the same file format, and never write to each other's files without the user choosing it. Every install records the real path of its Store in `<home>/.agentable/stores.json`; on launch and on demand it reads that list, compares, and asks per difference (copy here, copy there, keep different), optionally remembering the answer.

## Consequences

- One Project can hold two datasource files (`.agentable/` and the other product's folder).
- A remembered "take newest" never loosens safety by itself: turning Read-only connection off, weakening Confirm writes or lowering the Tier always asks. A deletion is a difference to ask about, never applied automatically.
- AI access, AI activity, history and UI settings are not compared: each install trusts its own agents separately.
- The library names no other product; it only knows "my Store" and "the Stores listed".

## Alternatives

- **One shared file read by both**: no drift, but a change in one product silently changes the other, and the embedding product could not keep data in its own folder.
