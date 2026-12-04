import { useState, useSyncExternalStore, type KeyboardEvent } from 'react';
import { NumericInput, TextInput } from './design';
import { getHostTerminalFont } from '../lib/terminal-registry';
import {
  getTerminalFontSetting,
  subscribeToTerminalFontSetting,
  updateTerminalFontSetting,
} from '../lib/terminal-font-settings';

/** The host's first family, unquoted: what an empty field gets. */
function hostFamilyName(): string {
  return getHostTerminalFont().family.split(',')[0]!.trim().replace(/^['"]|['"]$/g, '');
}

const commitOnEnter = (commit: () => void) => (event: KeyboardEvent) => {
  if (event.key !== 'Enter') return;
  event.preventDefault();
  commit();
};

/**
 * Settings → General: the terminals' font family and size. An empty field
 * follows the host's editor font. Each commits on blur or Enter, not per keystroke, so
 * typing does not refit every terminal (and resize its PTY) at each letter;
 * `draft === null` shows the stored value.
 */
export function TerminalFontSettings() {
  const setting = useSyncExternalStore(subscribeToTerminalFontSetting, getTerminalFontSetting);
  const [familyDraft, setFamilyDraft] = useState<string | null>(null);
  const [sizeDraft, setSizeDraft] = useState<string | null>(null);

  const commitFamily = () => {
    if (familyDraft !== null) updateTerminalFontSetting({ family: familyDraft });
    setFamilyDraft(null);
  };
  const commitSize = () => {
    if (sizeDraft !== null) {
      const px = Number(sizeDraft);
      // Empty hands the size back to the host; anything else non-positive snaps back.
      if (sizeDraft === '') updateTerminalFontSetting({ size: null });
      else if (Number.isFinite(px) && px > 0) updateTerminalFontSetting({ size: px });
    }
    setSizeDraft(null);
  };

  return (
    <div className="flex flex-col gap-2 text-sm text-foreground">
      <label className="flex items-center gap-1.5">
        <span className="shrink-0">Terminal font:</span>
        <TextInput
          value={familyDraft ?? setting.family ?? ''}
          onChange={setFamilyDraft}
          placeholder={hostFamilyName()}
          spellCheck={false}
          autoComplete="off"
          style={{ width: '18rem' }}
          className="min-w-0"
          onBlur={commitFamily}
          onKeyDown={commitOnEnter(commitFamily)}
        />
      </label>
      <label className="flex items-center gap-1.5">
        <span>Terminal font size:</span>
        <NumericInput
          value={sizeDraft ?? (setting.size === null ? '' : String(setting.size))}
          onChange={setSizeDraft}
          chars={3}
          placeholder={String(getHostTerminalFont().size)}
          className="placeholder:text-muted"
          onBlur={commitSize}
          onKeyDown={commitOnEnter(commitSize)}
        />
        <span className="text-muted">px</span>
      </label>
    </div>
  );
}
