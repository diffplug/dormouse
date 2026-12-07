import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useWorkspaceAlertPolicy } from './wall/use-workspace-alert-policy';
import { getWorkspace, setWorkspaceAlertDelivery, subscribeToWorkspaces } from '../lib/workspace-store';
import type { AlertDeliveryOverrides } from '../lib/alert-delivery-model';
import { ELEVATED_PANE_SHADOW, MODAL_OVERLAY_INSET, OVERLAY_MAX_HEIGHT, ModalCloseButton, ModalFrame, modalActionButton } from './design';
import { SecondsField, SwitchRow } from './AlarmSettingsControls';
import { SpeakTestButton } from './AlarmTestButtons';
import { EscapeLayers, escapeTopLayer } from './escape-layers';
import { MenuPicker } from './MenuPicker';

/** Choice-value prefix for an engine voice URI, beside `inherit` and `system`. */
const VOICE = 'voice:';

/** Workspace controls belong to the baseboard alarms, outside app-wide Settings. */
export function WorkspaceAlarmSettingsDialog({ onClose }: { onClose: () => void }) {
  const closeRef = useRef<HTMLButtonElement>(null);
  // The voice menu, which Escape closes before the dialog.
  const [escapeLayers] = useState<(() => void)[]>([]);
  return (
    <EscapeLayers value={escapeLayers}>
    <ModalFrame
      titleId="workspace-alarm-settings-title"
      layer="app"
      overlayClassName={MODAL_OVERLAY_INSET}
      className={`${OVERLAY_MAX_HEIGHT.modal} w-full max-w-lg overflow-y-auto`}
      style={{ boxShadow: ELEVATED_PANE_SHADOW }}
      initialFocusRef={closeRef}
      onEscape={() => escapeTopLayer(escapeLayers) || onClose()}
      onOutsideClick={onClose}
    >
      <div className="flex items-center gap-3">
        <h2 id="workspace-alarm-settings-title" className="flex-1 text-sm font-semibold">Workspace alert settings</h2>
        <ModalCloseButton ref={closeRef} onClick={onClose} />
      </div>
      <WorkspaceAlarmSettings />
    </ModalFrame>
    </EscapeLayers>
  );
}

/** This Workspace's sparse overrides over the application defaults
 *  (`docs/specs/alert.md` → Alarm settings). Absent fields inherit. */
export function WorkspaceAlarmSettings() {
  const { workspaceId: id, defaults, overrides = {}, policy } = useWorkspaceAlertPolicy();
  const name = useSyncExternalStore(subscribeToWorkspaces, () => (id ? getWorkspace(id)?.name : undefined));
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  useEffect(() => {
    const synth = globalThis.speechSynthesis;
    if (!synth) return;
    const refresh = () => setVoices(synth.getVoices());
    refresh();
    synth.addEventListener?.('voiceschanged', refresh);
    return () => synth.removeEventListener?.('voiceschanged', refresh);
  }, []);
  if (!id || name === undefined) return null;
  // The store drops undefined fields, which is how a field returns to inheritance.
  const change = <K extends keyof AlertDeliveryOverrides>(key: K, value: AlertDeliveryOverrides[K] | undefined) =>
    setWorkspaceAlertDelivery(id, { ...overrides, [key]: value });
  return (
    <section className="mt-4 border-t border-border pt-3 text-sm text-foreground">
      <h3 className="font-semibold">This workspace: {name}</h3>
      <div className="mt-1 text-muted">Unset choices follow the application defaults.</div>
      {(['speak', 'push'] as const).map((sink) => {
        const enabledKey = `${sink}Enabled` as const;
        const delayKey = `${sink}DelayMs` as const;
        const label = sink === 'speak' ? 'Speech' : 'Push';
        const inheritsDelay = overrides[delayKey] === undefined;
        return (
          <div key={sink} className="mt-3 flex flex-col gap-2">
            <div className="flex items-center gap-2">
              {/* One label width, so the Speech and Push choices line up. */}
              <span className="w-14 shrink-0">{label}</span>
              <MenuPicker label={`${label} for this workspace`} widthPx={160}
                value={overrides[enabledKey] === undefined ? 'inherit' : String(overrides[enabledKey])}
                onChoose={(value) => change(enabledKey, value === 'inherit' ? undefined : value === 'true')}
                choices={[
                  { value: 'inherit', label: `Default (${defaults[enabledKey] ? 'on' : 'off'})` },
                  { value: 'true', label: 'On' },
                  { value: 'false', label: 'Off' },
                ]} />
            </div>
            <SwitchRow label={`Use default ${label.toLowerCase()} delay (${defaults[delayKey] / 1000}s)`} on={inheritsDelay}
              onChange={(next) => change(delayKey, next ? undefined : policy[delayKey])} />
            {!inheritsDelay && <SecondsField label={`${label} delay`} valueMs={policy[delayKey]} onCommit={(value) => change(delayKey, value)} />}
          </div>
        );
      })}
      <div className="mt-3 flex flex-col items-start gap-1">
        Voice for this workspace
        <MenuPicker label="Voice for this workspace" widthPx={320}
          value={overrides.speakVoice === undefined ? 'inherit' : overrides.speakVoice === null ? 'system' : `${VOICE}${overrides.speakVoice}`}
          onChoose={(value) => change('speakVoice', value === 'inherit' ? undefined
            : value === 'system' ? null : value.slice(VOICE.length))}
          choices={[
            { value: 'inherit', label: 'Application default (system voice)' },
            { value: 'system', label: 'System voice' },
            ...(overrides.speakVoice && !voices.some((voice) => voice.voiceURI === overrides.speakVoice)
              ? [{ value: `${VOICE}${overrides.speakVoice}`, label: 'Unavailable voice, using system voice' }]
              : []),
            ...voices.map((voice) => ({ value: `${VOICE}${voice.voiceURI}`, label: `${voice.name} (${voice.lang})` })),
          ]} />
      </div>
      <div className="mt-2"><SpeakTestButton voice={policy.speakVoice} /></div>
      <button type="button" className={`${modalActionButton()} mt-3`}
        disabled={!Object.keys(overrides).length} onClick={() => setWorkspaceAlertDelivery(id, {})}>
        Use application defaults
      </button>
    </section>
  );
}
