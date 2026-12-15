import { useRef, useState } from 'react';
import type { OpenHandler } from 'dor/commands/types';
import { printableExact } from 'dor/commands/terminal-text';
import {
  ArrowSquareOutIcon,
  FileIcon,
  GlobeIcon,
  type Icon,
  ProhibitIcon,
  WarningIcon,
  WarningOctagonIcon,
  XIcon,
} from '@phosphor-icons/react';
import { writeTextToClipboard } from '../lib/clipboard-write';
import type { DisplayMatchVerdict, ExternalUriDecision } from '../lib/external-links';
import {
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

/** A stacked choice: its key in a slot as wide as `[Esc]`, so every label lines up. */
const ROW = 'flex items-baseline gap-2 text-left';
const KEY_SLOT = 'w-[5ch] shrink-0';
/** A row's icon, its bottom on the label's baseline, nudged onto the label line. */
const ROW_ICON = 'shrink-0 translate-y-1';

/** The web link handlers' glyphs. A Tool has none of its own, so its rows,
 *  and their Cancel, go without. */
const HANDLER_ICON: Record<string, Icon> = {
  webview: GlobeIcon,
  'system browser': ArrowSquareOutIcon,
};

function RowIcon({ icon: Glyph }: { icon: Icon }) {
  return <Glyph size={14} className={ROW_ICON} aria-hidden />;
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
  busy = false,
  error,
}: {
  request: ExternalLinkModalRequest;
  onCancel: () => void;
  /** Opens with `handlers[index]`; the first is the default. */
  onConfirm: (index?: number) => void;
  handlers?: OpenHandler[];
  /** Raised by a click that meant this link: its choices answer their number
   *  keys, and the default takes the focus, so Enter opens. Any other dialog,
   *  a program's or a plain click's on text hiding its target, leaves both off
   *  and starts on Cancel. */
  deliberate?: boolean;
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
  const numberKey = (index: number) => deliberate ? digitKey(index) : undefined;
  // A file link's viewers load as Tool rows, which have no icon, so the wait shows none either.
  const rowIcons = !(busy && !handlers.length) && handlers.every(handler => HANDLER_ICON[handler.tool]);
  // A file link opens inside Dormouse through `dor open`; any other hands off to another app.
  const plainIcon = openableDecision?.scheme === 'file' ? FileIcon : ArrowSquareOutIcon;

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
          {(handlers.length ? handlers : [null]).map((handler, index) => {
            // Nothing answers a number while the viewers load.
            const choiceKey = busy && !handler ? undefined : numberKey(index);
            return <ModalChoiceButton
              key={handler?.tool ?? ''}
              ref={index === 0 ? defaultRef : undefined}
              choiceKey={choiceKey}
              keyClassName={KEY_SLOT}
              tone={index === 0 && opensOnEnter ? 'primary' : 'secondary'}
              disabled={busy}
              onClick={() => onConfirm(index)}
              className={ROW}
            >
              {/* An unnumbered choice keeps the key's slot, so its label lines up with Cancel's. */}
              {!choiceKey && <span className={KEY_SLOT} />}
              {rowIcons && <RowIcon icon={handler ? HANDLER_ICON[handler.tool] : plainIcon} />}
              <span className="min-w-0 flex-1 break-words">
                {handler ? <>Open in {handler.tool}</> : busy ? 'Please wait…' : <>Open {buttonNoun}</>}
                {handler && <span className="block opacity-75">{handler.description} ({handler.reason})</span>}
              </span>
              {index === 0 && opensOnEnter && <Shortcut onFill>Enter</Shortcut>}
            </ModalChoiceButton>;
          })}
          <ModalChoiceButton ref={cancelRef} choiceKey="Esc" keyClassName={KEY_SLOT} onClick={onCancel} className={ROW}>
            {rowIcons && <RowIcon icon={XIcon} />}
            <span className="flex-1">Cancel</span>
            {!opensOnEnter && <Shortcut>Enter</Shortcut>}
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
