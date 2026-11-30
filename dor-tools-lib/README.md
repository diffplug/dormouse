# dor-tools-lib

The Dor Tool integration protocol, for Tools and for the hosts that run them. MIT-licensed, with no runtime dependencies. It is private until the protocol reaches 1.0, and its API may change before then.

- `dor-tools-lib/osc`: OSC 367. A Tool writes `serveSequence({ port, path })` once it listens and `stateSequence({ dirty })` on every change. A host reads both with `parseToolAnnounce` / `parseToolState`.
- Saving: a Tool that announces `serveSequence({ port, save: '/<token>/save' })` receives a `POST` of `TOOL_SAVE_REQUEST` there when the user presses Save in the host's close prompt, and answers with `toolSaveReply({ dirty })`, which a host reads with `parseToolSaveReply`. A `state` path beside it (`serveSequence({ port, save, state: '/<token>/state' })`) receives the same request before the host acts on the Tool, and answers `toolSaveReply({ dirty })` without saving.
- Reaping: a Tool that announces `serveSequence({ ..., dehydrate: true })` may be stopped while idle with Ctrl+C (`SIGINT`). It can write `dehydrateSequence(state)` on the way out, and reads that state back on restart with `readDehydrated(process.env.DORMOUSE_DEHYDRATE)`, which answers null when there is none. Its args alone must restart it correctly.
- `dor-tools-lib/frame`: `connectToolFrame(view)` lets a framed page answer the host's reads and applications of its reading position.
- `dor-tools-lib/protocol`: the reading-position channel's messages, validated in both directions.

The contract lives in Dormouse's `docs/specs/dor-tool.md`, and the package's own rules in `docs/specs/dor-tools-lib.md`.
