import { createContext, useContext } from 'react';
import { Shortcut } from '../design';

/** The properties' control keys, live whenever the properties show and labeled but for placement and close (`docs/specs/layout.md` → Header context menu). */
export const CONTEXT_KEYS = {
  copyId: 's', move: 'w', copyPath: 'c', explore: 'r', port: 'p', openIn: 'i', improve: 'm', break: 'b',
  todo: 't', aux: '!', keepOpen: 'k', back: '[', forward: ']', close: 'Escape',
  left: 'ArrowLeft', right: 'ArrowRight', top: 'ArrowUp', bottom: 'ArrowDown',
} as const;
/** Symbol keys a layout may print only under Option or AltGr: `[` is Option+5 on a German Mac and AltGr+8 on Windows,
 *  which reports Ctrl+Alt. The Wall's command keys allow the same (`SYMBOL_KEYS` in `keyboard/handle-pane-shortcuts.ts`). */
const PRINTED_SYMBOL_KEYS: ReadonlySet<string> = new Set(Object.values(CONTEXT_KEYS).filter(k => k.length === 1 && !/[a-z0-9]/i.test(k)));

/** Whether `event`'s modifiers leave it a context key: none, or Option/AltGr printing one of the symbol keys. */
export function contextKeyModifiersOk(event: { key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean }): boolean {
  if (event.metaKey) return false;
  return event.altKey ? PRINTED_SYMBOL_KEYS.has(event.key) : !event.ctrlKey;
}
/** A browser context's own keys; it shares `CONTEXT_KEYS` for the id, move, history, open-in, TODO, placement, and close. */
export const BROWSER_CONTEXT_KEYS = { reload: 'r', copyTitle: 'c', copyUrl: 'u', origin: 'o', desktop: 'd', phone: 'p', resize: 'z', size: 'v', agent: 'a' } as const;

const GLYPH: Record<string, string> = { ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓', Escape: 'Esc' };

/** Whether the keys are live and labeled: the properties' are, the terminal mode's are not. */
export const ContextKeysContext = createContext(false);

/** `key`'s label after its control's face, while the keys are live. */
export function KeyHint({ k }: { k: string | undefined }) {
  return useContext(ContextKeysContext) && k ? <Shortcut className="font-normal">{GLYPH[k] ?? k}</Shortcut> : null;
}

/** `text`, its first `k` bracketed in place while the keys are live (`[s]urface:1`), else the key after it.
 *  One span, so a flex parent's gap never splits the word. */
export function Mnemonic({ text, k }: { text: string; k: string }) {
  const live = useContext(ContextKeysContext);
  const at = live ? text.toLowerCase().indexOf(k.toLowerCase()) : -1;
  if (at < 0) return <span className="whitespace-nowrap">{text}<KeyHint k={k} /></span>;
  return <span className="whitespace-nowrap">{text.slice(0, at)}<Shortcut className="font-normal">{text[at]}</Shortcut>{text.slice(at + 1)}</span>;
}

/** Marks the control `key` activates; the context finds it by this. */
export const contextKey = (key: string | undefined) => (key ? { 'data-context-key': key } : {});

const inactive = (button: HTMLButtonElement) => button.disabled || button.getAttribute('aria-disabled') === 'true';

/** Presses the control `key` names inside `root` (`holdContextPress`); a marked wrapper presses
 *  the button inside it. Returns whether a control answered. */
export function activateContextKey(root: HTMLElement, key: string, code: string): boolean {
  const marked = root.querySelector<HTMLElement>(`[data-context-key="${CSS.escape(key)}"]`);
  const control = marked?.matches('button') ? marked as HTMLButtonElement : marked?.querySelector('button');
  if (!control || inactive(control)) return false;
  holdContextPress(control, code);
  return true;
}

let held: ((act: boolean) => void) | undefined;

/** Holds `button` down (`data-key-pressed`, which the shared press class sinks) while the key
 *  `code` stays down, and clicks it on that key's release, as a pointer's press acts on release.
 *  Another key pressed first lets it act at once, so rolled keys act in order; Escape, or the
 *  window losing focus, lets it go without acting, Escape consumed. */
export function holdContextPress(button: HTMLButtonElement, code: string): void {
  held?.(true);
  const release = (event: KeyboardEvent) => { if (event.code === code) finish(true); };
  const next = (event: KeyboardEvent) => {
    if (event.code === code) return;
    if (event.key !== 'Escape') return finish(true);
    event.preventDefault();
    event.stopPropagation();
    finish(false);
  };
  const blur = () => finish(false);
  const finish = (act: boolean) => {
    window.removeEventListener('keyup', release, true);
    window.removeEventListener('keydown', next, true);
    window.removeEventListener('blur', blur);
    button.removeAttribute('data-key-pressed');
    held = undefined;
    if (act && button.isConnected && !inactive(button)) button.click();
  };
  held = finish;
  button.setAttribute('data-key-pressed', '');
  window.addEventListener('keyup', release, true);
  window.addEventListener('keydown', next, true);
  window.addEventListener('blur', blur);
}
