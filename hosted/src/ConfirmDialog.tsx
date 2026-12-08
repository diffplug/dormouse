import { useId, useRef, type ReactNode } from "react";
import { PANEL_CLASS, siteButton } from "dormouse-lib/site/docs-tokens";
import { BUTTON_CLASS } from "./classes";

/**
 * Focus `target` when the page dropped focus to `<body>`: a confirm that
 * succeeds can unmount its own opener, and the browser has nowhere to return
 * focus to. Call it from the page that outlives the opener, once the change
 * that removed it renders.
 */
export function focusIfDropped(target: HTMLElement | null) {
  const active = document.activeElement;
  if (!active || active === document.body) target?.focus();
}

/**
 * A button that opens a modal confirmation. Focus opens on the default, so
 * Enter takes it: confirm with `enterConfirms`, else keep. Esc keeps, except
 * while busy, and the browser returns focus to the opener. It closes once
 * `onConfirm` settles, so a failure's error shows on the page.
 */
export function ConfirmDialog({
  opener, openerDisabled, title, children, keep, confirm, confirmDisabled, enterConfirms, busy, onConfirm,
}: {
  opener: string;
  openerDisabled?: boolean;
  title: string;
  children: ReactNode;
  keep: string;
  confirm: string;
  confirmDisabled?: boolean;
  enterConfirms?: boolean;
  busy: boolean;
  onConfirm: () => Promise<void>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const keepButton = useRef<HTMLButtonElement>(null);
  const confirmButton = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  return (
    <>
      <button
        className={BUTTON_CLASS}
        disabled={busy || openerDisabled}
        onClick={() => {
          dialog.current?.showModal();
          (enterConfirms ? confirmButton : keepButton).current?.focus();
        }}
      >
        {opener}
      </button>
      <dialog
        ref={dialog}
        aria-labelledby={titleId}
        className="m-auto w-[calc(100%-2rem)] max-w-lg bg-transparent p-0 backdrop:bg-black/70"
        onCancel={(event) => busy && event.preventDefault()}
      >
        <div className={PANEL_CLASS}>
          <h2 id={titleId} className="mb-2 font-display text-2xl">
            {title}
          </h2>
          {children}
          <div className="mt-6 flex flex-wrap justify-end gap-2">
            <button ref={keepButton} className={BUTTON_CLASS} disabled={busy} onClick={() => dialog.current?.close()}>
              {keep}
            </button>
            <button
              ref={confirmButton}
              className={siteButton({ size: "fit" })}
              disabled={busy || confirmDisabled}
              onClick={() => void onConfirm().finally(() => dialog.current?.close())}
            >
              {confirm}
            </button>
          </div>
        </div>
      </dialog>
    </>
  );
}
