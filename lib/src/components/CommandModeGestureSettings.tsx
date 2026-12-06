import { useSyncExternalStore } from 'react';
import { SwitchRow } from './AlarmSettingsControls';
import { UNDER_SWITCH_INDENT } from './design';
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
      disabled={setting.useDefault}
      value={shown[which]}
      onChoose={(code) => setCommandModeGestureSetting({
        useDefault: false, custom: { ...setting.custom, [which]: code as ModifierCode },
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
