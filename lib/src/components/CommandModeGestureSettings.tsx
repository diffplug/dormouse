import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { INLINE_ACTION_CLASS, MODAL_OVERLAY_INSET, ModalCloseButton, ModalFrame, modalActionButton } from './design';
import { MenuPicker } from './MenuPicker';
import {
  judgeDualTap,
  MODIFIER_CODES,
  newDualTapPractice,
  type DualTapVerdict,
  type LeaderGesture,
  type ModifierCode,
} from '../lib/dual-tap';
import {
  defaultLeaderGesture,
  formatLeaderGesture,
  getCommandModeGestureSetting,
  getLeaderGesture,
  modifierLabel,
  setCommandModeGestureSetting,
  subscribeToCommandModeGesture,
} from '../lib/command-mode-gesture';

/** Settings → General: the two keys that leave a terminal for command mode. */
export function CommandModeGestureSettings() {
  const setting = useSyncExternalStore(subscribeToCommandModeGesture, getCommandModeGestureSetting);
  const [testing, setTesting] = useState(false);
  const testRef = useRef<HTMLButtonElement>(null);
  const keysRef = useRef<HTMLDivElement>(null);
  const fallback = defaultLeaderGesture();
  const shown = setting.useDefault ? fallback : setting.custom;
  const keyPicker = (which: keyof LeaderGesture, other: ModifierCode) => (
    <MenuPicker
      label={which === 'first' ? 'First key' : 'Second key'}
      widthPx={200}
      value={shown[which]}
      onChoose={(code) => setCommandModeGestureSetting({
        useDefault: false, custom: { ...shown, [which]: code as ModifierCode },
      })}
      choices={MODIFIER_CODES.map((code) => ({
        value: code,
        label: modifierLabel(code),
        disabledReason: code === other ? 'The other key' : undefined,
      }))}
    />
  );
  return (
    <>
      <div className="flex flex-wrap items-baseline gap-x-3">
        <h3 className="text-sm font-semibold text-foreground">Command mode</h3>
        {/* Picking a key leaves the default; only a press here goes back to it,
            and the first key's picker takes the focus from the button it removes. */}
        <span className="text-sm text-muted">
          {setting.useDefault ? 'Using the default'
            : <button type="button" className={INLINE_ACTION_CLASS} onClick={() => {
              setCommandModeGestureSetting({ ...setting, useDefault: true });
              keysRef.current?.querySelector('button')?.focus();
            }}>
              Use the default ({formatLeaderGesture(fallback)})
            </button>}
        </span>
      </div>
      <div ref={keysRef} className="mt-2 flex flex-wrap items-center gap-1.5 text-sm text-foreground">
        <span>Tap</span>
        {keyPicker('first', shown.second)}
        <span>then</span>
        {keyPicker('second', shown.first)}
        <button ref={testRef} type="button" className={modalActionButton({ class: 'ml-1.5' })} onClick={() => setTesting(true)}>Test</button>
      </div>
      <div className="mt-1 text-sm leading-relaxed text-muted">
        Leaves the terminal for command mode. The second key must follow within half a second, with no other key between.
      </div>
      {testing && <CommandModeTest onClose={() => { setTesting(false); testRef.current?.focus(); }} />}
    </>
  );
}

/**
 * The open test's key handler. The listener is added as this module loads, so
 * ahead of every Wall's capture listener, which mounts later: while a test is
 * open, a key reaches no Wall and no terminal, so the gesture enters no command
 * mode. Escape passes, for `ModalFrame` to close the test.
 */
let tester: ((event: KeyboardEvent) => void) | null = null;
if (typeof window !== 'undefined') {
  window.addEventListener('keydown', (event) => {
    if (!tester || event.key === 'Escape') return;
    event.preventDefault();
    event.stopImmediatePropagation();
    tester(event);
  }, true);
}

const TEST_TITLE_ID = 'command-mode-test-title';
const SHOWN_TRIES = 4;

function keyName(event: KeyboardEvent): string {
  if ((MODIFIER_CODES as readonly string[]).includes(event.code)) return modifierLabel(event.code as ModifierCode);
  if (event.key === ' ') return 'Space';
  return event.key.length === 1 ? event.key.toUpperCase() : event.key;
}

const SAY: Record<DualTapVerdict, (gesture: LeaderGesture, pressed: string) => string> = {
  good: () => 'Good',
  late: () => 'Faster',
  notFirst: (gesture, pressed) => `That was ${pressed}. Start with ${modifierLabel(gesture.first)}.`,
  notSecond: (gesture, pressed) => `Then ${modifierLabel(gesture.second)}, not ${pressed}.`,
  between: () => 'Another key came between.',
};

/** Try the gesture in force, judged by its own detector, the latest tries listed by number. */
function CommandModeTest({ onClose }: { onClose: () => void }) {
  const gesture = useSyncExternalStore(subscribeToCommandModeGesture, getLeaderGesture);
  const [tries, setTries] = useState<{ n: number; text: string }[]>([]);
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const practice = newDualTapPractice();
    let n = 0;
    tester = (event) => {
      const verdict = judgeDualTap(gesture, practice, event);
      if (!verdict) return;
      const next = { n: ++n, text: SAY[verdict](gesture, keyName(event)) };
      setTries((shown) => [next, ...shown].slice(0, SHOWN_TRIES));
    };
    return () => { tester = null; };
  }, [gesture]);
  return (
    <ModalFrame
      titleId={TEST_TITLE_ID}
      layer="app"
      overlayClassName={MODAL_OVERLAY_INSET}
      className="w-full max-w-sm"
      initialFocusRef={closeRef}
      onEscape={onClose}
      onOutsideClick={onClose}
    >
      <div className="flex items-center justify-between gap-3">
        <h2 id={TEST_TITLE_ID} className="text-sm font-semibold text-foreground">Test command mode</h2>
        <ModalCloseButton ref={closeRef} onClick={onClose} />
      </div>
      <div className="mt-1 text-sm text-muted">
        Tap {modifierLabel(gesture.first)}, then {modifierLabel(gesture.second)}.
      </div>
      <ol aria-live="polite" className="mt-3 h-20 text-sm">
        {tries.map((item, index) => (
          <li key={item.n} className={index === 0 ? 'text-foreground' : 'text-muted'}>
            <span className="inline-block w-6 text-muted tabular-nums">{item.n}</span>{item.text}
          </li>
        ))}
      </ol>
    </ModalFrame>
  );
}
