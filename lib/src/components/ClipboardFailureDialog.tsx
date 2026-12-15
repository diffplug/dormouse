import { useRef, useState, useSyncExternalStore } from 'react';
import { CheckIcon, CopyIcon } from '@phosphor-icons/react';
import { writeTextToClipboard } from '../lib/clipboard-write';
import {
  CLIPBOARD_FAILURE_ISSUE_URL,
  dismissClipboardFailure,
  getClipboardFailure,
  subscribeToClipboardFailure,
  type ClipboardFailure,
} from '../lib/clipboard-failure';
import { ExternalTextLink } from './ExternalTextLink';
import { acquireChromeKeyboardLease } from './wall/chrome-keyboard-lease';
import { useDialogKeyboardOwner } from './wall/wall-context';
import { MODAL_OVERLAY_INSET, ModalChoiceButton, ModalCloseButton, ModalFrame, OVERLAY_MAX_HEIGHT } from './design';

/** Opens on a clipboard write that failed every way it could, asking the user
 *  to post its report to the tracking issue. */
export function ClipboardFailureGlobal() {
  const failure = useSyncExternalStore(subscribeToClipboardFailure, getClipboardFailure, getClipboardFailure);
  // Mounted outside every Wall, so it holds the chrome lease that mutes them all.
  useDialogKeyboardOwner(failure !== null, acquireChromeKeyboardLease);
  return failure ? <ClipboardFailureDialog failure={failure} onClose={dismissClipboardFailure} /> : null;
}

/** A page served over plain http:// gets no clipboard (`failure.insecure`), so
 *  the fix is the URL and there is no report to post. */
export function ClipboardFailureDialog({ failure, onClose }: { failure: ClipboardFailure; onClose: () => void }) {
  const focusRef = useRef<HTMLButtonElement>(null);
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const copyDetails = async () => {
    // Reporting this one would replace the evidence on screen.
    setCopyState(await writeTextToClipboard(failure.report, { reportFailure: false }) ? 'copied' : 'failed');
  };

  return (
    <ModalFrame
      titleId="clipboard-failure-title"
      layer="critical"
      backdrop="strong"
      elevation="modal"
      overlayClassName={MODAL_OVERLAY_INSET}
      className={`${OVERLAY_MAX_HEIGHT.modal} w-full ${failure.insecure ? 'max-w-[28rem]' : 'max-w-[36rem]'} overflow-y-auto`}
      initialFocusRef={focusRef}
      onEscape={onClose}
    >
      <div className="flex items-start gap-3">
        <h2 id="clipboard-failure-title" className="min-w-0 flex-1 text-sm leading-5 text-foreground">
          Copy failed{!failure.insecure && failure.count > 1 ? ` (${failure.count} times so far)` : ''}
        </h2>
        <ModalCloseButton onClick={onClose} />
      </div>
      {failure.insecure ? (
        <p className="mt-2 text-xs leading-5 text-muted">
          Copy doesn&apos;t work when this page is served from http://. Open it over https:// and try again.
        </p>
      ) : (
        <>
        <div className="mt-2 space-y-2 text-xs leading-5 text-muted">
          <p>
            Dormouse could not write to your clipboard. This happens rarely and we have not been able to reproduce it, so the details below are valuable.
          </p>
          <ol className="list-decimal space-y-1 pl-5">
            <li>Copy the details below.</li>
            <li>
              Add them as a comment on{' '}
              <ExternalTextLink href={CLIPBOARD_FAILURE_ISSUE_URL}>{CLIPBOARD_FAILURE_ISSUE_URL}</ExternalTextLink>
              , along with what you clicked and what you were doing just before.
            </li>
            <li>Then try your copy again; it usually works on a retry.</li>
          </ol>
          <p>The details describe the attempt (timing, focus, browser engine), never what you were copying.</p>
        </div>
        <textarea
          readOnly
          aria-label="Copy failure details"
          value={failure.report}
          className="mt-3 h-40 w-full resize-none rounded border border-border bg-app-bg p-2 font-mono text-xs text-foreground outline-none"
        />
        {copyState === 'failed' && (
          <p role="alert" className="mt-2 text-xs text-error">That copy failed too. Select the details above and copy them with the keyboard.</p>
        )}
        </>
      )}
      <div className="mt-4 flex justify-end gap-2 text-xs">
        {failure.insecure ? null : (
          <ModalChoiceButton ref={focusRef} choiceKey="1" tone="primary" onClick={() => void copyDetails()} className="inline-flex min-w-[7rem] items-center justify-center gap-1">
            {copyState === 'copied' ? <><CheckIcon size={14} weight="bold" aria-hidden />Copied</> : <><CopyIcon size={14} aria-hidden />Copy details</>}
          </ModalChoiceButton>
        )}
        <ModalChoiceButton ref={failure.insecure ? focusRef : undefined} choiceKey="Esc" onClick={onClose} className="min-w-[5rem]">
          Close
        </ModalChoiceButton>
      </div>
    </ModalFrame>
  );
}
