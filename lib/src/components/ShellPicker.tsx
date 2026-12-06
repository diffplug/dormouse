import { useSyncExternalStore } from 'react';
import { getShellsSnapshot, selectShell, shellIdentityKey, subscribeToShells } from '../lib/shell-store';
import { MenuPicker } from './MenuPicker';

/**
 * The Settings dialog's Shell row: pick which detected shell new terminals
 * spawn with (`lib/src/lib/shell-store.ts`). Choosing one swaps an untouched
 * pane in place — the store owns that dispatch, this is only the trigger.
 *
 * The dialog's `showShell` gate is the single owner of whether this row exists
 * at all (too few shells, or a host that owns shell selection).
 */
export function ShellPicker({ onSelect }: {
  /** Dismiss the parent Settings dialog after a choice, before the spawned
   *  terminal takes focus on the next animation frame. */
  onSelect: () => void;
}) {
  const { shells, selected } = useSyncExternalStore(subscribeToShells, getShellsSnapshot);
  return (
    <MenuPicker
      label="Shell"
      placeholder="Select shell"
      // A shell name is a basename, so this is generous.
      widthPx={200}
      className="bg-terminal-bg text-terminal-fg"
      choices={shells.map((shell) => ({ value: shellIdentityKey(shell), label: shell.name }))}
      value={selected && shellIdentityKey(selected)}
      onChoose={(key) => {
        const shell = shells.find((candidate) => shellIdentityKey(candidate) === key);
        if (!shell) return;
        onSelect();
        selectShell(shell);
      }}
    />
  );
}
