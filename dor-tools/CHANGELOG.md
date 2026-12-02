# Changelog

All notable changes to Dor Tools will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/).

## [Unreleased]

This folder holds `api` (the OSC 367 Tool protocol) and `suite` (the file, code, and folder Tools). Their changes are recorded here from this point on, split from Dormouse's own changelog.

- Add `scaffold` (`@dor-tools/scaffold`): the capability server, save relay, and page theme every Tool needs, moved out of `suite` under Tool-neutral names.
- A Tool now gets its `dehydrate` state back only as the `rehydrate` query parameter of its page's first request, after a reap and after a document navigation alike: the payload object, plus `"fragment"` when a link named a heading. `api` adds `REHYDRATE_PARAM`, `REHYDRATE_PARAM_LIMIT`, `rehydrateUrl`, and `withoutRehydrateParam`. The parameter's encoded value is at most 4,096 characters, and `dehydrateSequence` throws on a state that would pass it.
- Remove `DEHYDRATE_ENV` from `api` and `rehydrateFromDor` from `scaffold`: Dormouse no longer sets `DORMOUSE_DEHYDRATE` and no longer has `dor tool --rehydrate`. A Tool with no page gets no state back.
- The folder Tool reopens its view after a document navigation's Back or Forward, not only after a reap.
- Every OSC 367 limit counts UTF-8 bytes, not UTF-16 units, in the encoders and the parsers alike: the 4,096 payload, and the 2,048 of `serve`'s `path` and `save` and `open`'s `path` and `fragment`.
- Each `serve` replaces the last whole: a field left out returns to its default, so a Tool restates its `save` path and `dehydrate` every time. A `serve` without `port` leaves the page where it is, and one without `key` keeps the key.
- `serve` requires `"v": 1`, as every other verb does: one without it is not an announcement. `serveSequence` already wrote it.
- `open` replaces `preview` and `disposition` with `place` (`"preview"`, `"self"`, or `"new"`, the default; `"self"` interrupts the sending Tool and puts the target in its pane) and `trusted` (default false), and takes a `fragment` with any `place`. Set `trusted` only for a file the user picked in the Tool's page: Dormouse asks before opening an untrusted target as a page that runs its own script, a preview included. The folder Tool marks its picks `trusted`; the Markdown editor's links do not. `ToolOpen` and `openSequence` change to match.
- Remove `persist` from `serve` (and `ServeOptions` and `ToolAnnounce`). A Tool that must not be stopped announces without `dehydrate: true`; one that opted in withdraws by announcing again without it, or with `dehydrate: false` alone when it has no port.
