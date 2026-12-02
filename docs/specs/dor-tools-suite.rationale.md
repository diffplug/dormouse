# Built-in Tools — Rationale

> Informative evidence for `docs/specs/dor-tools-suite.md`, keyed by its headings.

## Packaging

A separate runtime bundle keeps viewer code out of ordinary CLI invocations while reusing the existing POSIX and Windows launchers, Node configuration, and Tool process lifecycle. Keeping the editor assets beside their runtime avoids depending on the build workspace after staging.

The built-ins and `@dor-tools/api` live in their own MIT repository, built on its own, so they take nothing from this repository's FSL packages: the path resolver that refuses a link to a share is a copy of `dor-lib-common`'s, and the folder viewer reads `.gitignore` files itself (decided 2026-12-01). That repository carries its own workspace file, lockfile, Node pin, and the override that patches Mermaid's KaTeX. This repository takes it as a submodule at the folder's old path, so every import, alias, and build path is unchanged and a change spanning both needs no npm publish (2026-12-02). From inside the submodule, pnpm treats it as the workspace root: the suite's `prebuild` builds its upstreams against the root-installed `node_modules` and installs nothing.

## File viewer

Innerdogfood QC in Chromium (2026-09) showed the native PDF plugin failing inside the normal iframe sandbox. PDFs use configured user Tools; the built-in viewer carries no PDF renderer dependency.

A CSS source preview escapes its contents, so its URLs cannot load assets. Scanning those references adds unused authority and can reject a small source file at the asset limit. CSS loaded by HTML is active, so its dependencies still enter the bounded grant.

Keeping the built-in viewer in the Tool's process tree reuses port discovery, kill, restart, and Workspace transfer. An OSC path carries the per-run URL capability without saving that secret in the restart command. Holding the selected file descriptors bounds what the server can read after launch; it trades automatic replacement-file refresh for a grant whose contents cannot widen through path replacement.

Without a title, a viewer's header falls back to its running command, `dor __view-file <path>`, where an editor would show the file name. The title strips controls because a file name can carry an OSC terminator, C1 ST included, that would end the sequence early.

## Markdown editor

MDXEditor 4.3.3 depends on Lexical `^0.48.0`; independent direct bumps to 0.52 install a second copy (PRs #1195 and #1205, 2026-10). Lexical's active editor state and node classes belong to its module instance, and the viewer's relative-link patch changes `LinkNode.prototype`, so even a successful build can leave editor helpers using the wrong state or patching a class MDXEditor never instantiates. These direct pins move only in the MDXEditor upgrade PR; grouping alone does not select compatible versions.

MDXEditor parses with `micromark-extension-mdx-md`, which disables CommonMark's indented code, and an extension's `disable` list only adds, so the parser cannot be made to keep it: a four-space block read as headings, lists, and paragraphs, and the first save after a one-word edit wrote it that way. The host therefore decides per page load, before the page mounts, with micromark's own CommonMark parse and no extensions, and serves Monaco for a `codeIndented` token. The parse costs about 1.3 ms and 1.3 MB of heap per KiB (Node 26, 2026-11-09: 336 ms and 332 MB at 256 KiB, 1.2 s and 1.3 GB at 1 MiB, out of a 4 GB heap at 8 MiB), so it decides every file up to 256 KiB, about 26 ms and 26 MB at 20 KiB. Past that a scan decides unparsed: a candidate, a line indented four columns past its enclosing list item's content where a block may start, outside a fence, opens the file as source. A scan that ran at every size let five real inputs open rich, each a silent rewrite on save: a closing fence indented four columns, an empty item before a blank line, an HTML comment ending on a line not starting with `<`, and a fence inside a comment or `<pre>` (2026-11-10). So the scan never models what it is unsure of (a tab, a blockquote, any HTML block or comment, an empty item's later lines) and flags it instead. It stays list-aware so that what the rich editor writes (nested and loose lists, fenced blocks in items) never passes it, and a large file in the editor's own format still opens rich. `source` reports the decision again on every load, and the rich page reloads into `view` when it is no longer rich: a Reload after a change on disk, the usual moment a file gains indented code, otherwise handed MDXEditor the new text, and its next save restructured it. Monaco's page shows no reason: its only message slot is the `role="alert"` error banner, and a notice there would announce the file as failed.

MDXEditor 4.3 parses `<!-- … -->` and discards it, and trims and re-serializes the whole document on export; without the comment node and style detection, saving a typical README after a one-word edit deleted its comments and rewrote every `-` bullet as `*` (measured 2026-10).

Issue #1254 (2026-10) exposed unconditional bracket escaping, literal angle brackets changing spelling across rich/source imports, and blank lines inserted after every heading. Serializer options keep simple labels and per-heading spacing without retaining a parallel source tree, while entity-encoding a text `<` survives MDX JSX parsing; a `>` cannot start JSX, and encoding it rewrote every `->` citation in this repository's specs. MDXEditor's always-loaded `==highlight==` serializer escapes every `=`, which broke `$a = b$` math and TOML front matter. Code and HTML still use their own serializers. MDXEditor also leaves its initial-normalization flag set after a failed import; treating source changes as edits after that failure permits repair and save.

Image sizes live in the document because GitHub shows an `<img>` without a `width` pixel for pixel: a Retina screenshot shown here at its recorded scale but left unsized in the file came out twice as large on GitHub. Writing the width on paste keeps the two renderings alike (2026-10).

GitHub shows an SVG with only a `viewBox` across the whole column, so it fills the column here too. Left alone, MDXEditor's inline-block image wrapper shrinks to fit an image with no width of its own and collapsed it to 0 × 0, though it loaded with a natural width; Chrome 150 and Playwright's WebKit agreed (2026-11), so the page fills the column for a loaded image it measures at zero width rather than reading the file again.

Image URLs carry a per-load generation because the browser keeps decoded images by URL: a reload that only remounted the editor still showed an image's old pixels after the file changed on disk (observed live, 2026-10).

Mermaid stays on 11: 12 makes its ELK layout (a 1.4 MB elkjs chunk) the default and restyles state diagrams, so diagrams would look different here than in renderers on dagre and the classic look; 12.0 was also three weeks old (2026-10).

Mermaid 11's `mermaid.core.mjs` dynamically imports the npm KaTeX package for `$$…$$` labels, so a scoped override to patched KaTeX changes the viewer bundle without adopting Mermaid 12. Omitting or stubbing that import would remove math labels from user documents; plain diagrams do not load it. The override addresses GHSA-238p-pmpm-9mq7 (2026-11).

The page keeps `'unsafe-inline'` scripts because the host injects its iframe shim inline (`docs/specs/theme.md` → Tool iframe themes), so the CSP alone does not stop inline event handlers. MDXEditor's stock `GenericHTMLNode` copies every document attribute onto a live element, and its image export builds an `<img>` with the document's attributes in the live document, where a `srcset` loads and fires `onerror`; both ran document script in Chromium (2026-10) with the page's save and paste routes in reach.

## Folder viewer

Ignore state is read from `.gitignore` files in JavaScript, matched by the `ignore` package, so the package spawns nothing and needs no shared git code (decided 2026-12-01). It had run `git check-ignore` behind `dor-lib-common`'s untrusted-repository checks, which read the repository's exclude files and index too; dimming is the only effect, so those differences were accepted.

A names-only folder viewer leaves file contents behind the existing one-file grant. A content-serving folder grant cannot hold descriptors for a whole tree from launch, so it would need open-per-request containment and a rewrite of the Local-file viewer checks.

Each page POST is its own connection, so two can arrive out of order. In a live run (2026-09-28), when POSTs still became `dor open` calls, a double-click's activate reached the renderer before its select, so the file opened as an ordinary split beside the folder viewer instead of pinning the slot the select was creating. Selects stay concurrent because supersession needs a newer select to reach the renderer while an older one is still in flight.

## Editing files

Monaco vendors DOMPurify inside its ESM sources, so overriding its npm dependency would leave the viewer's sanitizer unchanged: 0.57 vendors 3.4.15, and 0.58.0 vendors 3.4.17, fixing the five DOMPurify alerts tracked in #1574 (verified from the published tarballs, 2026-11).

Windows tests in 2026-10 (Node 22.22.3) showed an atomic Node rename failing with EPERM while the raw grant retained a descriptor. A protected owner-only document also acquired its parent directory's broader DACL after the ordinary rename path. Native replacement succeeded with the original grant still open and retained the document ACL. [Microsoft's ReplaceFileW contract](https://learn.microsoft.com/windows/win32/api/winbase/nf-winbase-replacefilew) records the metadata and ACL merge; ignoring merge errors would weaken the permission guarantee.

Microsoft documents ReplaceFile failures that have already moved the original or replacement file (1176/1177), as well as a native commit preceding a lost helper reply. Deleting the draft or backup after an unconfirmed replacement can therefore delete the only surviving bytes. Confirmed saves and failures before replacement still delete both.

The Windows draft inherits its directory's ACL, so a protected document in a more broadly readable directory exposes its unsaved draft to that directory's readers until replacement merges the document's ACL. An owner-only stage was tried and dropped (2026-10): creating it needed a PowerShell `Add-Type` P/Invoke to `CreateDirectoryW`, which compiled C# and spawned PowerShell a second time on every save, failed under Constrained Language Mode, and protected draft bytes only in that rare configuration.

The host's save request reaches the viewer process, but unsaved edits live only in a page's memory, and every other route is page-initiated, so the page holds a long-poll the viewer answers with a save request (2026-11). A request that completes passes the iframe proxy and the phone's frame tunnel as any other does; SSE and a WebSocket were rejected because a stream can be buffered on either path, and both need more code at each end. A page re-polls a few milliseconds after each answer, so a request that finds no poll open waits a short grace, and a page that connects mid-request is asked rather than missed. A dirty page between polls when every asked page has already answered is still missed, accepted because two live copies of one document is not a supported use (decided 2026-11). Pages carry ids so a second page loading the same document, such as the phone Client's frame reaching the same viewer through the iframe proxy, cannot report the Tool clean over another page's edits: with one dirty bit, the last report winning, it did (2026-11). A page's leaving is never inferred from silence, since a sleeping laptop, a dropped phone tunnel, and a crashed renderer all look like one, and a wrong guess loses edits. A page retries a failed report until it lands because a lost clean report kept the page dirty after a save, so its next edit changed nothing the viewer printed, and a lost dirty one hid the edits. A dirty report still in flight as its page unloads can land after the page's clean leave, on another connection, and stick until the viewer exits, erring toward a prompt. The viewer prints every dirty report, a repeat included, because the host records the Tool clean after its own save request: with a vanished page still counted, the next edit would otherwise change nothing printed and the host would read the Tool clean over it.

A failed poll is retried with backoff because the iframe save channel it replaced was `postMessage`, which survives a laptop sleep, a proxy restart, or a dropped phone tunnel; a page that stopped polling would answer "not connected" until a reload discarded its edits (2026-11). A Tool that exited under a screencast renderer, whose tab outlives it, costs one request per 10 s.

## Document links

Lexical 0.48 formats a bare Markdown filename such as `b.md` as `https://b.md` in the live anchor, while retaining the original URL in its node. The viewer preserves validated document references in that rendering step so ordinary clicks and the link dialog agree (innerdogfood, 2026-10).
