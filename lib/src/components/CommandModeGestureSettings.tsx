import { useSyncExternalStore } from 'react';
import { SwitchRow } from './AlarmSettingsControls';
import { SELECT_CLASS, UNDER_SWITCH_INDENT } from './design';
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
    <select
      aria-label={which === 'first' ? 'First key' : 'Second key'}
      className={`${SELECT_CLASS} disabled:cursor-not-allowed disabled:opacity-45`}
      disabled={setting.useDefault}
      value={shown[which]}
      onChange={(event) => setCommandModeGestureSetting({
        useDefault: false, custom: { ...setting.custom, [which]: event.target.value as ModifierCode },
      })}
    >
      {MODIFIER_CODES.map((code) => (
        <option key={code} value={code} disabled={code === other}>{modifierLabel(code)}</option>
      ))}
    </select>
  );
  return (
    <>
      <h3 className="text-sm font-semibold text-foreground">Command mode</h3>
      <div className="mt-2">
        <SwitchRow
          label={`Use the default (${formatLeaderGesture(fallback)})`}
          on={setting.useDefault}
          onChange={(useDefault) => setCommandModeGestureSetting({ ...setting, useDefault })}
        />
      </div>
      <div className={`${UNDER_SWITCH_INDENT} mt-2 flex flex-wrap items-center gap-1.5 text-sm text-foreground`}>
        <span>Tap</span>
        {keyPicker('first', shown.second)}
        <span>then</span>
        {keyPicker('second', shown.first)}
      </div>
      <div className={`${UNDER_SWITCH_INDENT} mt-1 text-sm leading-relaxed text-muted`}>
        Leaves the terminal for command mode. The second key must follow within half a second, with no other key between.
      </div>
    </>
  );
}
