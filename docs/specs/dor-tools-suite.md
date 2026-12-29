# Built-in Tools

> - See `docs/specs/glossary.md` for Surface / Session / Pane vocabulary.
> - Owns the built-in Tools — the [file handlers](#file-handlers) and `builtin:folder` — and their runtime package launched through `dor`. `dor open` dispatch, the Preview slot, OSC 367, and close consent belong to `docs/specs/dor-tool.md`; the listeners' audited rules to `docs/specs/security-local.md` → Local-file viewer.

## Packaging

- **Must bundle the viewers and their runtime dependencies into `dist/runtime.js` in `@dor-tools/suite`**, without workspace or installed-package resolution at runtime.
- **Must stage the runtime and its adjacent `viewer` assets together under `dor/dist/builtin`**. Both hosts copy that tree with the CLI.
- **Must keep `file-viewer-format`, the page builders (`editor-page`, `folder-viewer-page`, `error-viewer-page`) with their CSPs, and `editor-routes` with its imports free of Node runtime dependencies**: lib's renderer and host modules import the first, the website playground serves the pages and answers the editor routes (`docs/specs/tutorial.md` → Playground filesystem), and every build of lib source maps `@dor-tools/suite/*` to this package's `src`, as it maps `dor/*`. `dor-tools/suite/test/browser-shared.test.mjs` bundles them for a browser.
- **Must load the runtime in the launcher's process only for valid `__view-*` invocations.**
- **Must preserve literal viewer targets and error messages across Windows batch expansion**, including `%NAME%` and `!NAME!`.
- **Must speak the Tool protocol through `@dor-tools/api` and serve through `@dor-tools/scaffold`** (`docs/specs/dor-tools-api.md`, `docs/specs/dor-tools-scaffold.md`), **its only workspace dependencies**, writing every message through the scaffold's `tellHost`: a viewer run with no key serves its page and tells nothing.
- **Must build and test with nothing outside `dor-tools/`**: paths and workspace dependencies stay inside it (rationale). [`diffplug/dor-tools` CI](https://github.com/diffplug/dor-tools) builds and tests it independently.
- **Must move the `dor-tools/` submodule's pin to a commit pushed to `diffplug/dor-tools`, in one commit with the root `pnpm-lock.yaml` it needs** (rationale): `git -C dor-tools fetch origin && git -C dor-tools checkout <commit>`, `pnpm install`, then commit `dor-tools` with `pnpm-lock.yaml`.
- **Must declare every built-in in the package's own `dormouse.yml` under its name without `builtin:`, each running the built `dist/main.js` on `$TARGET` as its `__view-*` entry does**, so a built copy runs from its folder as user Tools (`dor-tools/suite/README.md`). Neither file is staged.

Source of truth: `dor-tools/suite/scripts/build.mjs`; `dor/scripts/stage-builtins.mjs`; `loadBuiltinViewers` in `dor/src/node-host.ts`; `dor-tools/suite/dormouse.yml`; `dor-tools/suite/src/main.ts`. Tests: `dor/test/builtin-viewers.test.mjs`; `dor-tools/suite/test/main.test.mjs`.

## File handlers

The file handlers, in default order (`docs/specs/dor-tool.md` → Opening local files); fonts and unknown formats have none. Each runs as `dor __view-<name>` and keys apart under its result `name`, the handler's without `builtin:`.

| Handler | Opens | Edits |
|---|---|---|
| `builtin:markdown` | `.md` and `.markdown` | [Markdown editor](#markdown-editor) |
| `builtin:image` | images, SVG included | PNG and JPEG: [Image editor](#image-editor) |
| `builtin:html` | HTML, rendered | — |
| `builtin:media` | audio and video | — |
| `builtin:code` | every textual format, Markdown, HTML, and SVG included, as source | [Code editor](#code-editor) |

**Must prefer known extensions over filename-based text fallbacks; source extensions open as inert text in the editor.**

**Must run each file handler as a Tool-owned `dor` process.** Text/source previews grant only their opened file, apart from [Markdown images](#markdown-editor), and skip dependency inspection. (rationale) Oversized HTML and referenced CSS stream without dependency inspection. **The grant contains at most 256 files** — the opened document and statically referenced relative HTML/CSS assets within its directory tree — and exceeding that bound fails the open without serving a partial grant. **Never expand the grant through root-relative, external, or dynamic references**; requests can read only granted paths.

**Must title the built-in viewers' Session with the canonical target's basename via `OSC 2`**, controls stripped. (rationale)

**Must require a user Tool for PDFs**, including files named `README.pdf`. (rationale)

**Must retain media/HTML grant descriptors until the Tool exits.** Refresh reads those files again; replacements and dependency-graph changes require restarting. **Must report a view it cannot edit clean as it starts**, and every viewer its path (`docs/specs/dor-tool.md` → Open files). **Must be safe to stop** (`docs/specs/dor-tool.md` → Reaping): the [Markdown editor](#markdown-editor)'s `dehydrate` payload is its reading position, and every other view writes `{"v":1}`, kept nothing, so no stop waits. A rehydrated or reopened viewer opens its file afresh, losing what else its page held (cursor, selection, other views' scroll, undo history, media playback). Cold restore creates a fresh URL capability; Workspace movement keeps the live binding.

Source of truth: `BUILTIN_HANDLERS` and `fileViewerFormat` in `dor-tools/suite/src/file-viewer-format.ts`; `runFileViewer` in `dor-tools/suite/src/file-viewer.ts`. Tests: `dor-tools/suite/test/file-viewer.test.mjs`.

## Editing files

**Must keep a built-in Tool's state on disk or in its Session, never in the page's browser storage**: a remote Client's frame can lose that storage (`docs/specs/pocket-app.md` -> "Frame origin").

**Must render supported UTF-8 text other than Markdown in bundled Monaco**. Never execute source text or load its referenced assets.

**Must save only on Save or Cmd/Ctrl+S, to the opened canonical file.** Preserve UTF-8 BOM and the dominant line ending (mixed endings are normalized). Bound text to 8 MiB; reject invalid UTF-8. Atomically replace only after comparing the submitted revision with current disk bytes and file identity; a conflict or write failure keeps the edit dirty. New edits during a save remain dirty after that save succeeds. Reload asks before discarding edits and reads the current authorized file, including atomic replacements. **Must share concurrent reloads, reject reads overtaken by edits or saves, and keep edits after applying a reload dirty.**

**Must preserve document permissions on replacement.** Drafts sit beside the document (POSIX `0600`, then the document's mode; Windows inherits the directory ACL), and on Windows the replaced original is backed up there too. **Must keep the draft and backup when replacement is unconfirmed** and report their location: failure can mean partial replacement or a commit before its reply. (rationale)

**Must report dirty state in order through OSC 367** (`docs/specs/dor-tool.md` → Unsaved changes).

**Must report a Tool dirty while any of its pages last reported dirty**; the viewer reports its first state, each change, and each page's dirty report (rationale). **A page reports clean as it unloads; silence never clears its edits** (rationale). **Must deliver a page's latest state until it lands**, retrying as a poll does.

**Must announce `save` only for an editable document and answer the host's save request through its pages**, which hold the edits (rationale); **must retry a failed save poll while the page lives, backing off, never spinning, and keeping an owed outcome** (rationale). **Must reply clean only when every page asked ends clean**, a page connecting mid-request included, else dirty with the first error, **and an error, never clean, when no page is connected or one asked misses the host's deadline** (`TOOL_SAVE_TIMEOUT_MS`).

Source of truth: `saveText` / `StorePath` in `dor-tools/suite/src/editor-routes.ts`; `replaceEditable` in `dor-tools/suite/src/editable-file.ts`; `savePages` in `dor-tools/scaffold/src/host-save.ts`; `documentSession` in `dor-tools/suite/viewer/document-session.ts`; `dor-tools/suite/viewer/editor.ts`. Tests: `dor-tools/suite/test/atomic-save.test.mjs`.

## Markdown editor

**Never let saves change what renders: `builtin:markdown` opens a file in MDXEditor's page, Reload included, unless it holds indented code, or past 256 KiB candidate lines** (rationale); those open in Monaco. Saving, reloading, and dirty reports follow [Editing files](#editing-files).

- **Must resolve the viewer's direct `lexical` and `@lexical/link` imports to the same installed modules MDXEditor uses** (rationale).
- **Must support GFM tables, task lists, frontmatter, code blocks, fenced `mermaid` diagrams including `$$…$$` math labels, and a whole-document source mode showing a clean document's file text**, which a parse error opens, showing it. **Must let source edits remain dirty and saveable after a parse error, and allow repaired source back into rich text.** Mermaid stays on 11 (rationale).
- **Must keep HTML comments verbatim and save with one final newline, the file's majority bullet and thematic-break marker, and unpadded tables**. **Must retain simple standalone bracket labels, entity-encode only text `<`, unescape lone mid-line `=`, and preserve recognized headings' existing blank-line choice**, with new or renamed headings following the majority style; ambiguous Markdown keeps the serializer's escapes. Other spelling follows MDXEditor's serialization. Its normalization of loaded text is not an edit (rationale).
- **Never let document HTML reach the live DOM outside an allowlist** of tags and attributes, `href` limited to `http(s):`, `mailto:`, fragments, and scheme-less paths; saving keeps every original attribute, escaped, and HTML images serialize in an inert document. Mermaid diagrams are the one other path, under mermaid's own sanitizer (`docs/specs/security-local.md` → "Local-file viewer"; rationale).
- **Must serve images on request from regular image-format files at or under the document's canonical directory**, named by a relative or an absolute path, by realpath, under a `sandbox` CSP. Nothing else loads, external URLs included.
- **Never show an image at a size the document does not state**: unsized, it shows pixel for pixel, within the column; an image with no width of its own, such as an SVG with only a `viewBox`, fills the column (rationale). A pasted or dropped PNG or JPEG with a recorded scale goes in at its pixel width over that scale (rationale).
- **Must write a pasted or dropped PNG, JPEG, GIF, WebP, or SVG beside the document as a new file**, signature-checked, at most 32 MiB, never replacing a file; its reference is an unsaved edit.
- **Must rename a listed image on disk at once**, to an image name in its own directory not starting with `.`, never replacing another file (case-only renames allowed); rewritten references are an unsaved edit.
- **Must show an image's current pixels after Reload**, including a file changed outside the page (rationale).
- **Never rewrite a Markdown image's stated dimensions when its file is edited.**

Source of truth: `dor-tools/suite/viewer/markdown.tsx`; `safeCreateDOM` in `dor-tools/suite/viewer/markdown-safety.ts`; `editorRoutes` in `dor-tools/suite/src/editor-routes.ts`; `dor-tools/suite/src/markdown-images.ts`. Tests: `dor-tools/suite/test/markdown-editor.test.mjs`.

### Document links

- **Must follow a document link on plain click**, and offer Open in another surface and Edit link on its context menu. Cmd/Ctrl-click chooses another Surface. Dispatch, and any confirmation the host asks first, follows `docs/specs/dor-tool.md` → Document navigation. (rationale)
- **Must open a local image's file the same way on Edit or double-click**, with a link's context menu whose edit item opens it.
- **Must let an enclosing link own double-click and context-menu behavior.**
- **Must treat only a scheme-less relative reference or an absolute local path as a document link**, a relative one resolved from the opened canonical file's directory with parent references allowed, its query ignored; never a `//` network path, and on POSIX never a Windows drive path. HTTP(S)/mail links keep their handling.
- **Must send document opens to the Tool process**, which emits OSC 367 (`docs/specs/security-local.md` → Local-file viewer), **only after the page's state and position reports land**, so `state` prints and the payload is current first; **never navigate relative to the capability URL**. The page receives only sent/error, with host failures shown by the Surface.
- **Must resolve a fragment to the rendered heading whose case-folded, punctuation-stripped, duplicate-suffixed id it names**, never writing ids into saved Markdown. A fragment in the document shown, however named, scrolls in the page, and the process sends no `open`; a missing heading reports an error while retaining the document.
- **Must report the reading position, editor mode and scroll offset, to the process as it changes**, whose payload is the last bounded report. **Must open at the position its run was handed**, in its page's first request (`docs/specs/dor-tool.md` → OSC 367), **else at the handed fragment's heading.**

Source of truth: `dor-tools/suite/viewer/markdown.tsx`; `markdownLink` in `dor-tools/suite/src/markdown-links.ts`; `runFileViewer` in `dor-tools/suite/src/file-viewer.ts`.

## Image editor

- **Must leave a PNG or JPEG past 32 MiB or 2²⁶ pixels, or an animated, HDR, or narrow-range PNG, view-only**, judged from its header before decoding.
- **Must save the submitted bytes unchanged, within 32 MiB**, under the revision, identity, permission, and replacement rules of [Editing files](#editing-files).
- **Must re-encode untouched PNG pixels exactly**, at 8 bits per channel, keeping the recorded resolution and the source's color metadata except a non-RGB ICC profile: verbatim in its own format, across formats only an RGB profile, converted. EXIF is dropped, pixels written upright.

Source of truth: `editorRoutes` in `dor-tools/suite/src/editor-routes.ts`; `imageEditability` in `dor-tools/suite/src/image-editability.ts`; `decodeImage` / `encodeImage` in `dor-tools/suite/viewer/image/io.ts`. Tests: `dor-tools/suite/test/image-codec.test.mjs`.

## Code editor

`builtin:code` opens its file in the [Editing files](#editing-files) Monaco page. **Must refuse binary formats.**

## Folder viewer

`builtin:folder`, the default folder viewer (`docs/specs/dor-tool.md` → Folders), is a Tool-owned `dor` process, titled as in [File handlers](#file-handlers):

- **Must list names and entry types only, lazily loading expanded directories, and never serve file contents** (rationale).
- **Must flag what a directory's `.gitignore` files ignore, read afresh per listing** from the nearest directory at or above it holding a `.git` entry (else the root) down to it, applied as git applies them; **only a regular file of at most 64 KiB, never through a link, its lines past 1,024 characters skipped.** Unlike git, it reads no `.git/info/exclude` or global excludes file, and can flag a tracked file (rationale).
- **Must compact a directory whose only entry is a directory into a slash-separated row**, up to 32 levels per listing; hidden/ignored entries count as siblings. Never compact through a symlink child.
- **Must refresh expanded directories and ignore superseded results or errors**, preserving the select/activate contract through Refresh and Collapse all.
- **Must read at most 100,000 names and retain at most 5,000 entries before following symlinks.**
- **Must route the page's select and activate through its own process**: a same-origin POST to its capability listener, which writes it to the Tool's terminal as a `trusted` OSC 367 `open` (`docs/specs/dor-tool.md` → OSC 367), `place: "preview"` for a select and `"new"` for an activate, in arrival order. The page learns only that it was sent, or, for a path or serialized payload the OSC encoder refuses, an error instead of a write.
- The context menu opens a file in its default app or reveals an entry (on Linux, its folder), within `docs/specs/security-local.md` S153. A page given no file manager has no menu.
- **Must hold an activate until every select in flight settles**, keeping selects concurrent. (rationale)
- **Must be safe to stop** (`docs/specs/dor-tool.md` → Reaping): the process writes the view its page reports — expanded folders, selection, ignored toggle, as root-relative paths — as its `dehydrate` payload and reopens it, skipping vanished paths, with no preview.

Source of truth: `runFolderViewer` in `dor-tools/suite/src/folder-viewer.ts`; `folderViewerPage` in `dor-tools/suite/src/folder-viewer-page.ts`. Tests: `dor-tools/suite/test/folder-viewer.test.mjs`.

## Error viewer

**Must show why an OSC 367 `open` failed** when the host runs `dor __view-error <target> <message>` in the preview slot (`docs/specs/dor-tool.md` → OSC 367): one page naming the target's basename and the message, both escaped, with no script, served by the shared capability listener and titled as in [File handlers](#file-handlers). No handler name selects it.

Source of truth: `runErrorViewer` in `dor-tools/suite/src/error-viewer.ts`; `VIEW_ERROR_ARGV` in `dor-tools/suite/src/file-viewer-format.ts`.

## Future

**Scope: builtins-as-user-tools** — what still differs for a copy run from the package's `dormouse.yml`, until it behaves as the bundled built-ins do:

- A link to an HTML or SVG file opening in a copy of `code` or `folder` asks for confirmation; under `builtin:code` or `builtin:folder` it does not (`linkOpenNeedsConfirmation` in `lib/src/components/wall/tool-navigation.ts`).
- A failed preview shows the bundled [Error viewer](#error-viewer), never a copy's.
- A copy needs a `node` on `PATH` and a built `dist`; the bundled ones run on Dormouse's own Node.
