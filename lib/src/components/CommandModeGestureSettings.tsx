import { useSyncExternalStore } from 'react';
import { INLINE_ACTION_CLASS } from './design';
import { MenuPicker } from './MenuPicker';
import { MODIFIER_CODES, type LeaderGesture, type ModifierCode } from '../lib/dual-tap';
import {
  defaultLeaderGesture,
  formatLeaderGesture,
  getCommandModeGestureSetting,
  modifierLabel,
  setCommandModeGestureSetting,
  subscribeToCommandModeGesture,
} from '../lib/command-mode-gesture';

/** Settings → General: the two keys that leave a terminal for command mode. */
export function CommandModeGestureSettings() {
  const setting = useSyncExternalStore(subscribeToCommandModeGesture, getCommandModeGestureSetting);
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
      <h3 className="text-sm font-semibold text-foreground">Command mode</h3>
      {/* Picking a key leaves the default; only a press here goes back to it. */}
      <div className="mt-2 text-sm text-muted">
        {setting.useDefault ? 'Using the default'
          : <button type="button" className={INLINE_ACTION_CLASS} onClick={() => setCommandModeGestureSetting({ ...setting, useDefault: true })}>
            Use the default ({formatLeaderGesture(fallback)})
          </button>}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-1.5 text-sm text-foreground">
        <span>Tap</span>
        {keyPicker('first', shown.second)}
        <span>then</span>
        {keyPicker('second', shown.first)}
      </div>
      <div className="mt-1 text-sm leading-relaxed text-muted">
        Leaves the terminal for command mode. The second key must follow within half a second, with no other key between.
      </div>
    </>
  );
}
