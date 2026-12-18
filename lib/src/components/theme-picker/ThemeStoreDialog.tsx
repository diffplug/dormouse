import { type ChangeEvent, useEffect, useRef, useState } from 'react';
import type { OpenVSXExtension } from '../../lib/themes';
import { ModalCloseButton, modalSurface, NativeModalDialog } from '../design';
import {
  addInstalledTheme,
  applyTheme,
  fetchExtensionThemes,
  getBundledThemes,
  getInstalledThemes,
  removeInstalledTheme,
  restoreActiveTheme,
  searchThemes,
  setActiveThemeId,
} from '../../lib/themes';

/** Mount only while open (`NativeModalDialog`). */
export function ThemeStoreDialog({
  onClose,
  onThemesChanged,
}: {
  onClose: () => void;
  onThemesChanged: () => void;
}) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<OpenVSXExtension[]>([]);
  const [loading, setLoading] = useState(false);
  // One entry per row, since installs run concurrently: a single slot would be
  // cleared by whichever install settled first, re-enabling a row still in flight.
  const [installing, setInstalling] = useState<ReadonlySet<string>>(() => new Set());
  const [error, setError] = useState<string | null>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const searchEpoch = useRef(0);

  useEffect(() => () => {
    if (debounceRef.current !== null) clearTimeout(debounceRef.current);
  }, []);

  const handleInput = (event: ChangeEvent<HTMLInputElement>) => {
    const value = event.target.value;
    // Supersede pending answers at the keystroke, including during the debounce.
    const epoch = ++searchEpoch.current;
    const searching = Boolean(value.trim());
    setQuery(value);
    setLoading(searching);
    if (debounceRef.current !== null) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(async () => {
      setError(null);
      if (!searching) {
        setResults([]);
        return;
      }
      try {
        const response = await searchThemes(value, 0, 20);
        if (searchEpoch.current === epoch) setResults(response.extensions);
      } catch (reason) {
        if (searchEpoch.current === epoch) setError(reason instanceof Error ? reason.message : 'Search failed');
      } finally {
        if (searchEpoch.current === epoch) setLoading(false);
      }
    }, 300);
  };

  const installedThemes = results.length ? getInstalledThemes() : [];
  return (
    <NativeModalDialog
      onClose={onClose}
      className={`${modalSurface({ padding: 'none', elevation: 'modal' })} fixed inset-0 z-50 m-auto h-[420px] w-[min(380px,calc(100vw-2rem))] backdrop:bg-app-bg/50`}
    >
      <div className="flex h-full flex-col">
        <div className="flex items-center justify-between border-b border-border px-4 py-3">
          <span className="text-sm font-medium">Install theme from OpenVSX</span>
          <ModalCloseButton onClick={onClose} aria-label="Close theme store" />
        </div>

        <div className="px-4 py-2">
          <input
            type="text"
            value={query}
            onChange={handleInput}
            placeholder="Search themes..."
            autoFocus
            className="w-full rounded border border-input-border bg-input-bg px-3 py-1.5 text-sm text-foreground outline-none placeholder:opacity-65"
          />
        </div>

        <div className="flex-1 overflow-y-auto px-4 pb-3">
          {error ? (
            <div className="rounded px-3 py-2 text-sm text-error">
              {error}
            </div>
          ) : null}
          {loading ? <div className="py-8 text-center text-sm text-muted">Searching...</div> : null}
          {!loading && results.length === 0 && query.trim() ? (
            <div className="py-8 text-center text-sm text-muted">No themes found</div>
          ) : null}
          {!loading && !query.trim() ? (
            <div className="py-8 text-center text-sm text-muted">
              Search for a VS Code theme to install
            </div>
          ) : null}
          {results.map((extension) => {
            const key = `${extension.namespace}/${extension.name}`;
            // Installing a bundled extension would duplicate its <namespace>.<name>.<slug> ids.
            const prefix = `${extension.namespace}.${extension.name}.`;
            const bundled = getBundledThemes().some((theme) => theme.id.startsWith(prefix));
            const installed = installedThemes.some(({ origin }) => origin.kind === 'installed' && origin.extensionId === key);
            const isInstallingThis = installing.has(key);
            const install = async () => {
              setInstalling((current) => new Set(current).add(key));
              setError(null);
              try {
                const themes = await fetchExtensionThemes(extension.namespace, extension.name);
                // The Themes category also lists icon-theme extensions, which carry no color theme.
                if (themes.length === 0) throw new Error('This extension has no color themes');
                for (const theme of themes) addInstalledTheme(theme);
                setActiveThemeId(themes[0].id);
                applyTheme(themes[0]);
                onThemesChanged();
              } catch (reason) {
                setError(reason instanceof Error ? reason.message : 'Install failed');
              } finally {
                setInstalling((current) => {
                  const next = new Set(current);
                  next.delete(key);
                  return next;
                });
              }
            };

            return (
              <div key={key} className="flex items-center gap-3 rounded px-2 py-2 transition-opacity hover:opacity-85">
                {extension.files?.icon ? (
                  <img src={extension.files.icon} alt="" className="h-8 w-8 shrink-0 rounded" />
                ) : (
                  <div
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded border border-input-border bg-input-bg text-sm text-muted"
                  >
                    VS
                  </div>
                )}
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-medium">{extension.displayName || extension.name}</div>
                  <div className="truncate text-sm text-muted">
                    {extension.namespace} - {extension.downloadCount.toLocaleString()} downloads
                  </div>
                </div>
                {bundled ? (
                  <span className="shrink-0 px-2 py-1 text-sm text-muted">Built in</span>
                ) : installed ? (
                  <button
                    type="button"
                    onClick={() => {
                      // Re-read at click time in case another tab changed the installed set.
                      for (const { id, origin } of getInstalledThemes()) {
                        if (origin.kind === 'installed' && origin.extensionId === key) removeInstalledTheme(id);
                      }
                      restoreActiveTheme();
                      onThemesChanged();
                    }}
                    className="shrink-0 rounded px-2 py-1 text-sm text-muted transition-colors hover:text-foreground"
                  >
                    Remove
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={install}
                    disabled={isInstallingThis}
                    className="shrink-0 rounded bg-button-bg px-2 py-1 text-sm text-button-fg transition-opacity hover:opacity-90 disabled:opacity-50"
                  >
                    {isInstallingThis ? 'Installing...' : 'Install'}
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </NativeModalDialog>
  );
}
