# @dor-tools/api

The Dor Tool integration protocol, for Tools and for the hosts that run them. MIT-licensed, with no runtime dependencies. It is private until the protocol reaches 1.0, and its API may change before then.

- `@dor-tools/api/osc`: OSC 367. A Tool writes `serveSequence({ port, path })` once it listens and `stateSequence({ dirty })` on every change. A host reads both with `parseToolAnnounce` / `parseToolState`.
- Saving: a Tool that announces `serveSequence({ port, save: '/<token>/save' })` receives a `POST` of `TOOL_SAVE_REQUEST` there when the user presses Save in the host's close prompt, and answers with `toolSaveReply({ dirty })`, which a host reads with `parseToolSaveReply`.
- Reaping: a Tool that announces `serveSequence({ ..., dehydrate: true })` may be stopped while idle with Ctrl+C (`SIGINT`). It can write `dehydrateSequence(state)` on the way out, and reads that state back with `readDehydrated`, which answers null when there is none: from `process.env.DORMOUSE_DEHYDRATE` after a reap, else from what `dor tool --rehydrate` prints after a document navigation, which may also carry the link's `fragment`. Its args alone must restart it correctly.

The contract lives in Dormouse's `docs/specs/dor-tool.md`, and the package's own rules in `docs/specs/dor-tools-api.md`.
