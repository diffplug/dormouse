/**
 * The approval a tool waits on before it runs
 * (`docs/specs/dor-tool.md` -> Trust).
 *
 * `dormouse.yml` is repo-controlled and its entries execute, so this is the only
 * thing that grants trust. It is rendered in the tool's own pane rather than as a
 * modal for two reasons: several pending tools can coexist without fighting over
 * one dialog, and "close" has something to close. It is still Dormouse's own
 * chrome — a click here is not reachable from inside a PTY, which a prompt
 * printed into the terminal would be, since `dor send` can forge keystrokes.
 *
 * The pane holds no PTY while this is showing. Nothing from the repo has run.
 */
import { useContext, useEffect } from 'react';
import { hasShellInputControls } from 'dor/commands/shell-quote';
import { printableExact } from 'dor/commands/terminal-text';
import { registerSurfaceFocusHandle } from '../../lib/terminal-registry';
import { usePaneChrome } from './use-pane-chrome';
import { usePanePrompt } from './pane-prompt';
import { WallActionsContext } from './wall-context';
import { PaneMessage, modalActionButton } from '../design';
import { toolPendingFromParams } from './browser-surface';
import type { PaneProps } from './pane-props';

export function ToolApproval({ params, id, onResolve }: PaneProps & {
  onResolve: (id: string, choice: 'upstream' | 'folder' | 'decline' | 'retry') => void;
}) {
  const actions = useContext(WallActionsContext);
  const prompt = usePanePrompt(id, () => onResolve(id, 'decline'));
  const promptRef = prompt.ref;
  usePaneChrome(id, promptRef);
  // Entering the pane focuses the prompt itself, never a grant.
  useEffect(() => registerSurfaceFocusHandle(id, {
    focus: () => promptRef.current?.focus({ preventScroll: true }),
    blur: () => promptRef.current?.blur(),
  }), [id, promptRef]);
  const pending = toolPendingFromParams(params);
  if (!pending) return null;

  // Shown exactly: a format character a path or argument carries appears as
  // its escape, and text with a control the host refuses never offers a grant
  // (`docs/specs/security-local.md` -> Dor Tool configuration).
  const { name, run, path, projectRoot, upstreamUrl } = pending;
  const refused = [name, run, path, projectRoot, upstreamUrl ?? ''].some(hasShellInputControls);

  return (
    <PaneMessage {...prompt} className="outline-none" contentClassName="flex flex-col gap-4" onMouseDown={() => actions.onClickPanel(id)}>
      <div className="flex flex-col gap-1 font-mono text-muted">
        <div className="text-foreground">dor tool {printableExact(name)}</div>
        <div>will launch</div>
        <code className="rounded bg-app-bg px-2 py-1 text-foreground">{printableExact(run)}</code>
        <div>and show any page it serves</div>
      </div>

      {refused ? <div role="alert" className="text-error">This Tool contains terminal control characters, so it cannot be approved.</div>
        : pending.error ? <div role="alert" className="text-error">{printableExact(pending.error)}</div> : null}

      <div className="flex flex-col gap-2">
        {refused ? null : pending.trustRecorded ? (
          <button
            type="button"
            className={modalActionButton({ tone: 'primary' })}
            onClick={() => onResolve(id, 'retry')}
          >
            Retry
          </button>
        ) : upstreamUrl ? (
          <button
            type="button"
            className={modalActionButton({ tone: 'primary' })}
            onClick={() => onResolve(id, 'upstream')}
          >
            Always allow for upstream {printableExact(upstreamUrl)}
          </button>
        ) : null}
        {!pending.trustRecorded && !refused ? (
          <button
            type="button"
            className={modalActionButton()}
            onClick={() => onResolve(id, 'folder')}
          >
            Always allow for folder {printableExact(projectRoot)}
          </button>
        ) : null}
        <button
          type="button"
          className={modalActionButton()}
          onClick={() => onResolve(id, 'decline')}
        >
          {pending.trustRecorded ? 'Close' : 'Disallow and close'}
        </button>
      </div>

      <div className="text-xs text-muted/80">
        {pending.trustRecorded ? 'Permission is saved. Retry checks the Tool configuration again. Closing this pane keeps the permission.' : (
          <>{printableExact(path)} decides what this runs. Allowing the upstream covers any
            folder whose git config names it, every clone and worktree included;
            allowing the folder covers this checkout only. Declining records nothing.</>
        )}
      </div>
    </PaneMessage>
  );
}
