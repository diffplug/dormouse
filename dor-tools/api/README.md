# @dor-tools/api

The Dor Tool integration protocol, for Tools and for the hosts that run them. MIT-licensed, with no runtime dependencies. It is private until the protocol reaches 1.0, and its API may change before then.

- `@dor-tools/api/osc`: OSC 367. A Tool writes `serveSequence({ port, path })` once it listens, each one replacing the last whole, and `stateSequence({ dirty })` on every change. A host reads both with `parseToolAnnounce` / `parseToolState`.
- Saving: a Tool that announces `serveSequence({ port, save: '/<token>/save' })` receives a `POST` of `TOOL_SAVE_REQUEST` there when the user presses Save in the host's close prompt, and answers with `toolSaveReply({ dirty })`, which a host reads with `parseToolSaveReply`.
- Reaping: a Tool that announces `serveSequence({ ..., dehydrate: true })` may be stopped while idle with Ctrl+C (`SIGINT`). It can write `dehydrateSequence(state)` on the way out. When the host holds a state for the next run (after a reap, or a document navigation's Back or Forward, or a link that named a heading), it appends `REHYDRATE_PARAM` to the first URL it opens for that run: the payload object, plus the link's `fragment`, as `rehydrateUrl` writes it, capped at `REHYDRATE_PARAM_LIMIT` encoded characters. The Tool reads it from its page's first request with `readDehydrated`, which answers null when there is none, and a host's renderer remembers the address `withoutRehydrateParam` leaves. Its args alone must restart it correctly.

The contract lives in Dormouse's `docs/specs/dor-tool.md`, and the package's own rules in `docs/specs/dor-tools-api.md`.
