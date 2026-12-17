import { useRef, useState, type ReactNode } from 'react';
import type { OpenHandler } from 'dor/commands/types';
import { printableExact } from 'dor/commands/terminal-text';
import { ArrowSquareOutIcon, FileIcon, ProhibitIcon, WarningIcon, WarningOctagonIcon, XIcon } from '@phosphor-icons/react';
import { writeTextToClipboard } from '../lib/clipboard-write';
import type { DisplayMatchVerdict, ExternalUriDecision } from '../lib/external-links';
import {
  CHOICE_ICON_SLOT_CLASS,
  CHOICE_KEY_SLOT_CLASS,
  digitKey,
  MODAL_OVERLAY_INSET,
  ModalChoiceButton,
  ModalCloseButton,
  ModalFrame,
  ModalReviewBlock,
  OVERLAY_MAX_HEIGHT,
  Shortcut,
} from './design';

export interface ExternalLinkModalRequest {
  uri: string;
  displayText: string;
  verdict: DisplayMatchVerdict;
  decision: ExternalUriDecision;
  /** Why this open is asked about, below the target. */
  note?: string;
}

/** A stacked choice: its key in `CHOICE_KEY_SLOT_CLASS`, then its icon and label. */
const ROW = 'flex items-baseline gap-2 text-left';
/** A row's icon in its slot, the slot's bottom on the label's baseline, nudged onto the label line. */
function RowIcon({ children }: { children: ReactNode }) {
  return <span aria-hidden className={`${CHOICE_ICON_SLOT_CLASS} translate-y-1`}>{children}</span>;
}

// "Open ___" button label suffix: the scheme noun sits next to the cursor, so
// the user sees what they're committing to. Another app's scheme is shown as is.
const STANDARD_NOUNS: Record<string, string> = { http: 'URL in system browser', https: 'URL in system browser', file: 'file', mailto: 'email' };

function pickOpenButtonNoun({ scheme, uri, otherApp }: { scheme: string; uri: string; otherApp: boolean }): React.ReactNode {
  return otherApp ? <code className="font-mono">{schemePrefix(scheme, uri)}</code> : STANDARD_NOUNS[scheme];
}

function schemePrefix(scheme: string, uri: string): string {
  return uri.slice(scheme.length + 1).startsWith('//') ? `${scheme}://` : `${scheme}:`;
}

export function ExternalLinkModal({
  request,
  onCancel,
  onConfirm,
  handlers = [],
  deliberate = false,
  numbered = true,
  busy = false,
  error,
}: {
  request: ExternalLinkModalRequest;
  onCancel: () => void;
  /** Opens with `handlers[index]`; the first is the default. */
  onConfirm: (index?: number) => void;
  /** A web link's renderers bring their icons; a Tool brings none, so its rows, and their Cancel, go without. */
  handlers?: (Pick<OpenHandler, 'tool'> & Partial<OpenHandler> & { icon?: ReactNode })[];
  /** Raised by a click that meant this link: the default takes the focus, so
   *  Enter opens. Any other dialog, a program's or a plain click's on text
   *  hiding its target, starts on Cancel. */
  deliberate?: boolean;
  /** Off for a question a Tool can raise unasked, before a page runs its
   *  script: a digit typed for something else must not answer it. */
  numbered?: boolean;
  busy?: boolean;
  error?: string;
}) {
  const defaultRef = useRef<HTMLButtonElement>(null);
  const copyRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);

  const openableDecision = request.decision.status === 'openable' ? request.decision : null;
  const blockedDecision = request.decision.status === 'blocked' ? request.decision : null;
  // Terminal text, shown exactly: a blocked URL keeps whatever got it blocked.
  // An openable one shows what opens, which the parser may have respelled
  // (a lookalike host as punycode, a `\` authority as `/`).
  const displayUri = printableExact(openableDecision?.uri || request.decision.displayUri || request.uri);
  const verdict = request.verdict;
  const isDeceptive = verdict === 'deceptive';
  const buttonNoun = openableDecision ? pickOpenButtonNoun(openableDecision) : 'URL';
  // Enter never changes meaning under the user's finger: a dialog that opens
  // while its viewers load keeps it on Cancel once they arrive.
  const [startedBusy] = useState(busy);
  // Another app's link starts on Cancel even from a click: Enter never hands one over.
  const opensOnEnter = deliberate && !startedBusy && openableDecision !== null && !openableDecision.otherApp && !isDeceptive && !busy;
  const numberKey = (index: number) => numbered ? digitKey(index) : undefined;
  // A file link's viewers load as Tool rows, which have no icon, so the wait shows none either.
  const rowIcons = !(busy && !handlers.length) && handlers.every(handler => handler.icon);
  // A file link opens inside Dormouse through `dor open`; any other hands off to another app.
  const PlainIcon = openableDecision?.scheme === 'file' ? FileIcon : ArrowSquareOutIcon;

  const handleCopy = () => {
    void writeTextToClipboard(request.uri);
    onCancel();
  };

  return (
    <ModalFrame
      titleId="external-link-modal-title"
      layer="critical"
      backdrop="strong"
      elevation="modal"
      overlayClassName={MODAL_OVERLAY_INSET}
      className={`${OVERLAY_MAX_HEIGHT.modal} w-full max-w-[34rem] overflow-y-auto`}
      // Deceptive: focus the copy, so a default Enter doesn't dismiss silently.
      // Otherwise the default open when Enter may take it, else Cancel/Close.
      // A new ref moves the focus: to Cancel while busy, back once it is not.
      initialFocusRef={isDeceptive ? copyRef : opensOnEnter ? defaultRef : cancelRef}
      onEscape={onCancel}
    >
      <div className="flex items-start gap-3">
        <h2
          id="external-link-modal-title"
          className="min-w-0 flex-1 text-sm leading-5 text-foreground"
        >
          {isDeceptive ? (
            <DeceptiveTitle displayText={request.displayText} />
          ) : blockedDecision ? (
            <BlockedTitle reason={blockedDecision.reason} />
          ) : openableDecision?.otherApp ? (
            <OtherAppTitle scheme={openableDecision.scheme} displayText={verdict === 'plain' ? request.displayText.trim() : ''} />
          ) : (
            <OpenTitle verdict={verdict} displayText={request.displayText} />
          )}
        </h2>
        <ModalCloseButton onClick={onCancel} />
      </div>

      {/* Bordered nested box: explicit exception to the bg-only chrome rule
          in DESIGN.md. The URL is the literal artifact the user is being
          asked to scrutinize, and a framed box reads better than a bare
          bg-shift in this high-stakes context. */}
      <ModalReviewBlock className="mt-3" wrap="breakAll">
        {displayUri}
      </ModalReviewBlock>

      {request.note && openableDecision && !isDeceptive && (
        <p className="mt-3 text-xs text-muted">{request.note}</p>
      )}
      {openableDecision?.otherApp && !isDeceptive && (
        <p className="mt-3 text-xs text-muted">
          Dormouse hands this link to whichever app is registered for{' '}
          <code className="font-mono">{openableDecision.scheme}:</code> links, and cannot check what that app does
          with it. Open it only if you trust the program that printed it.
        </p>
      )}
      {error && <p role="alert" className="mt-3 break-words text-xs text-error">{printableExact(error)}</p>}

      {openableDecision && !isDeceptive ? (
        <div className="mt-4 flex flex-col gap-1.5 text-xs">
          {(handlers.length ? handlers : [null]).map((handler, index) => (
            <ModalChoiceButton
              key={handler?.tool ?? ''}
              ref={index === 0 ? defaultRef : undefined}
              // Nothing answers a number while the viewers load.
              choiceKey={busy && !handler ? undefined : numberKey(index)}
              keyClassName={CHOICE_KEY_SLOT_CLASS}
              tone={index === 0 && opensOnEnter ? 'primary' : 'secondary'}
              disabled={busy}
              onClick={() => onConfirm(index)}
              className={ROW}
            >
              {rowIcons && <RowIcon>{handler ? handler.icon : <PlainIcon size={14} />}</RowIcon>}
              <span className="min-w-0 flex-1 break-words">
                {handler ? <>Open in {handler.tool}</> : busy ? 'Please wait…' : <>Open {buttonNoun}</>}
                {handler?.description && <span className="block opacity-75">{handler.description} ({handler.reason})</span>}
              </span>
              {index === 0 && opensOnEnter && <Shortcut onFill>Enter</Shortcut>}
            </ModalChoiceButton>
          ))}
          <ModalChoiceButton ref={cancelRef} choiceKey="Esc" keyClassName={CHOICE_KEY_SLOT_CLASS} tone={opensOnEnter ? 'secondary' : 'primary'} onClick={onCancel} className={ROW}>
            {rowIcons && <RowIcon><XIcon size={14} /></RowIcon>}
            <span className="flex-1">Cancel</span>
            {!opensOnEnter && <Shortcut onFill>Enter</Shortcut>}
          </ModalChoiceButton>
        </div>
      ) : (
        <div className="mt-4 flex justify-end gap-2 text-xs">
          {isDeceptive && (
            <ModalChoiceButton ref={copyRef} choiceKey={numberKey(0)} tone="primary" onClick={handleCopy}>
              Copy deceptive URL to clipboard
            </ModalChoiceButton>
          )}
          <ModalChoiceButton
            ref={cancelRef}
            choiceKey="Esc"
            tone={isDeceptive ? 'secondary' : 'primary'}
            onClick={onCancel}
            className={isDeceptive ? 'min-w-[5rem]' : 'min-w-[6rem]'}
          >
            Close
          </ModalChoiceButton>
        </div>
      )}
    </ModalFrame>
  );
}

function OpenTitle({
  verdict,
  displayText,
}: {
  verdict: DisplayMatchVerdict;
  displayText: string;
}) {
  if (verdict === 'plain' && displayText.trim()) {
    return (
      <>
        Confirm open: <span className="font-semibold">{printableExact(displayText.trim())}</span>
      </>
    );
  }
  return <>Confirm open</>;
}

function IconTitle({ icon, children }: { icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <span className="flex items-start gap-1.5">
      {icon}
      <span className="leading-snug">{children}</span>
    </span>
  );
}

const TITLE_ICON = 'mt-px shrink-0 text-error';

function OtherAppTitle({ scheme, displayText }: { scheme: string; displayText: string }) {
  return (
    <IconTitle icon={<WarningIcon size={14} weight="fill" className={TITLE_ICON} aria-hidden />}>
      This link opens another app: <code className="font-mono font-semibold">{scheme}:</code>
      {displayText && <> — <span className="font-semibold">{printableExact(displayText)}</span></>}
    </IconTitle>
  );
}

function DeceptiveTitle({ displayText }: { displayText: string }) {
  return (
    <IconTitle icon={<WarningOctagonIcon size={14} weight="fill" className={TITLE_ICON} aria-hidden />}>
      Deceptive link text was{' '}
      <span className="font-semibold">{printableExact(displayText.trim())}</span>, URL was:
    </IconTitle>
  );
}

function BlockedTitle({ reason }: { reason: string }) {
  return (
    <IconTitle icon={<ProhibitIcon size={14} weight="bold" className={TITLE_ICON} aria-hidden />}>
      Blocked. <span className="text-muted">{reason}</span>
    </IconTitle>
  );
}
