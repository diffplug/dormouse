# Terminal context

> - See `docs/specs/glossary.md` for Surface / Session / Pane vocabulary.
> - Owns helper lifecycle.
> - Layout owns context composition and input focus; terminal-state owns shell semantics; alert owns suppression; transport owns live recovery; dor-cli owns helper-origin `dor` commands.

## Helper lifecycle

- **Must create at most one helper per source, lazily on first context opening.** Closing the source during startup cancels creation. Helpers cannot have helpers.
- **Must start with the configured shell in the source PTY's process directory, as the host reads it (`getCwd`), never the directory the source reports**, using the ordinary split fallback when unavailable. **Where the host cannot read it** (Windows, which has no such read, or a failed read), **must start in the local directory the source reports**; a source reporting none starts in the host default. Shell exports and virtual environments are not inherited. SSH integration is outside this feature.
- **Never write to a helper's PTY on its own**: a helper starts its shell and runs nothing.
- **Must keep a helper as the user left it across reopening**, its shell, scrollback, and directory, whether or not it has been used; only Reset replaces it.
- **Must hide a retained helper without terminating its PTY**; revealing or promoting reuses the same xterm element. Renderer resource lifetime follows `docs/specs/layout.md` → "Renderer".
- **Must keep a helper's directory independent of its source**, showing both locations prominently when they differ. Unknown directory state is not evidence of a match.
- **Must retain exited output**, offer Reset, and avoid automatic restart loops.
- **Must pause exit and process-inspection polling while the context is hidden**, its Workspace out of view included. Reopening publishes a helper's exit; source closure inspects work on demand.

**Must make Reset an explicit discard**, confirmed first; under Labs it asks nothing and the old helper becomes a pending kill (`docs/specs/reopen.md` → "Labs: No-confirm delayed kill"), which the host stops counting as the source's one helper until a restore re-owns it. Cancellation changes nothing; confirmation disposes the old helper and launches a fresh one in the source's current directory.

Source of truth: `openHelper` / `closeHelperParent` in `lib/src/lib/helper-terminal.ts`. Tests: `lib/src/lib/helper-terminal.test.ts`.

## Promotion and source closure

Workspace movement: `docs/specs/standalone.md` → Transfer.

**Must promote the actual Session into a regular split beside its source**, preserving the PTY, xterm, scrollback, directory, partial input, and identity. Close context, make its Surface id targetable, and focus the promoted terminal. Failed placement restores auxiliary host ownership. The source's next opening creates a new helper.

**Must reject Reset, source retirement, and duplicate Promote during ownership transfer**, including from a reopened context. A failed transfer or rollback reports its error and resumes inspection so promotion can be retried.

**Must close an idle helper with its source**, even when it has user input or scrollback. The idle shell itself is not running work. Existing source-work confirmation remains applicable.

**Must block source closure while its helper has running work**, warn, and reveal the helper. The user stops the work there and retries closure; no force-close-both or automatic promotion is offered. Failed process inspection keeps both terminals and reports the error. CLI attempts to close such a source return failure.

**Must include hidden helper work in shutdown checks**, including helpers whose source Surface or Workspace is pending kill. The helper's host inspection also detects background descendants; unresolved inspection, including a process table missing the live PTY process, counts conservatively as work. **Never count a Windows shell's own processes as work**: Git Bash's MSYS bash beneath its launcher, `wsl.exe`'s relay, host and console. Inspection cannot see work inside WSL or past an MSYS exec; a foreground command there still counts through shell integration. Minimizing the source hides its context and retains the helper.

Source of truth: `beginPromotion` / `cancelPromotion` / `finishPromotion` / `helperHasWork` in `lib/src/lib/helper-terminal.ts`; `closeSurface` / `requestKill` / `contextActions` in `lib/src/components/Wall.tsx`; `countRunningSessions` in `lib/src/lib/terminal-state-store.ts`.

## Presentation coverage

**Must make diagnostic text drag-selectable**, including detail-dialog errors, without focusing the helper. Copy routing follows `docs/specs/mouse-and-clipboard.md` → "Terminal context input".

Port action overflow follows `docs/specs/layout.md` → "Header context menu".

The Window-host workspace picker follows `docs/specs/layout.md` → Moving Surfaces between Workspaces.

Source of truth: `TerminalContextView` in `lib/src/components/wall/TerminalContextView.tsx`.

## Tool context

**Must show a Tool's primary Session in Terminal Context instead of creating an auxiliary helper**; one whose run ended is a plain terminal with a helper (`docs/specs/dor-tool.md` → Run end). Reuse the title explanation, directory, port, and alert presentation, showing Tool command status without helper Reset or Promote controls; a preview slot's adds Keep open (`docs/specs/layout.md` → Pane header). Pending approval cannot open context.

**Must mount only one terminal view for the Tool at a time**, moving its retained xterm between the full pane and context without disposing the Session. Context keystrokes, including terminal clipboard chords, belong to that terminal and never reach the browser underneath. Closing context preserves both processes and browser state.

**Must offer a Tool's context a copy of an improve prompt** naming the Tool, its kind, Surface, and origin (`docs/specs/dor-tool.md` → Persistence and hosts), or an anonymous Tool's launch command. **Never put Tool-emitted or page-supplied text in it** (announced serve path or name, page title or URL, terminal output, title candidates, the reported directory): the user hands it to an agent with their authority.

Source of truth: `TerminalContext` in `lib/src/components/wall/TerminalContext.tsx`; `TerminalContextView` in `lib/src/components/wall/TerminalContextView.tsx`; `ToolPanel` in `lib/src/components/wall/ToolPanel.tsx`; `toolImprovePrompt` in `lib/src/components/wall/tool-improve-prompt.ts`. Tests: `lib/src/components/wall/TerminalContext.test.tsx`, `lib/src/components/Wall.test.tsx`.

## Future

**Scope: remote-context** — Pocket context composition, remote helper creation, and SSH integration.
