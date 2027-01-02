import { RESOLVABLE_VSCODE_VAR_NAMES } from './vscode-color-registry';
import {
  inferVscodeThemeKind,
  normalized,
  resolveMissingVscodeThemeVars,
} from './vscode-color-resolver';

let materializedVars = new Map<string, string>();

/** Remove the inline fallbacks we wrote that nobody has since overwritten. */
function removeOwnedVars(): void {
  for (const [name, value] of materializedVars) {
    if (normalized(document.body.style.getPropertyValue(name)) === value) {
      document.body.style.removeProperty(name);
    }
  }
}

function recomputeDocumentVars(): void {
  // Inline fallbacks otherwise hide newly supplied stylesheet/inherited values,
  // so drop ours before reading the host's current cascade.
  removeOwnedVars();
  const styles = getComputedStyle(document.body);
  const hostVars: Record<string, string> = {};
  for (const name of RESOLVABLE_VSCODE_VAR_NAMES) {
    const value = normalized(styles.getPropertyValue(name));
    if (value) hostVars[name] = value;
  }
  const desired = resolveMissingVscodeThemeVars(hostVars, inferVscodeThemeKind());
  // None of these names has an inline value now: ours were just removed, and
  // anyone else's shows in `hostVars`, so the resolver leaves it alone.
  materializedVars = new Map(Object.entries(desired));
  for (const [name, value] of materializedVars) document.body.style.setProperty(name, value);
}

export function installVscodeThemeVarResolver(): () => void {
  if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') {
    return () => {};
  }

  recomputeDocumentVars();

  let scheduled = false;
  let disposed = false;
  const observer = new MutationObserver(() => {
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      if (disposed) return;
      recomputeDocumentVars();
      // Removing and restoring our inline fallbacks is synchronous. Discard
      // those writes so they cannot schedule an endless self-refresh loop.
      observer.takeRecords();
    });
  });
  observer.observe(document.body, { attributes: true, attributeFilter: ['class', 'style'] });
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style'] });

  return () => {
    disposed = true;
    observer.disconnect();
    removeOwnedVars();
    materializedVars = new Map();
  };
}

export function getMaterializedVscodeThemeVars(): ReadonlyMap<string, string> {
  return materializedVars;
}
