import { NAVIGATION_CANCELLED_ERROR, PREVIEW_SUPERSEDED_ERROR } from 'dor/commands/types';
import { SURFACE_CONTROL_METHODS } from 'dor/protocol';
import { requestExternalLinkConfirmation } from './external-link-confirmation';
import { classifyDisplayMatch, decodeFileLink, localFileLinkPreviewPath, namesForgeReference } from './external-links';
import { getPlatform } from './platform';
import { dispatchDorControlRequest } from './platform/dor-control-dispatch';
import { normalizeFileUriPath } from './terminal-state';
import { getInheritableCwd } from './terminal-state-store';

/** A click's preview; `failed` once its refusal opened the dialog. */
interface LinkPreview { id: string; uri: string; failed: boolean }
/** The last click's preview. */
let lastPreview: LinkPreview | null = null;

/**
 * An `OSC 8` link click in Session `id` (`docs/specs/dor-tool.md` -> Terminal
 * links). A local `file:` link whose display text names its target is opened as
 * a `dor open` from that Session: the click previews it, and a double-click's
 * second click (`detail` 2) pins it. Every other link, and an open the host
 * refuses, goes to the confirmation dialog — once per double-click. A target
 * that would run its own script asks once it is resolved, and a double-click's
 * pin replaces its preview's question; declining opens nothing further.
 */
export function activateTerminalLink(
  id: string,
  event: Pick<MouseEvent, 'detail' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>,
  uri: string,
  displayText: string,
): void {
  const preview = event.detail < 2;
  // A pin's own preview, recorded at its first click. The serial launch queue
  // answers that preview first.
  const ownPreview = !preview && lastPreview?.id === id && lastPreview.uri === uri ? lastPreview : null;
  if (preview) lastPreview = null;
  const path = localFileLinkPreviewPath(uri, displayText);
  // Keep the Session's CWD across confirmation and viewer selection, falling
  // back to the linked file's directory. A drive or POSIX root keeps its slash.
  // The host still validates the link.
  let cwd = getInheritableCwd(id);
  if (cwd === undefined) {
    const file = path ?? decodeFileLink(uri)?.path;
    if (file !== undefined) {
      const native = normalizeFileUriPath(file);
      const dir = native.slice(0, native.lastIndexOf('/'));
      cwd = /^([A-Za-z]:)?$/.test(dir) ? `${dir}/` : dir;
    }
  }
  const source = { surfaceId: id, cwd };
  // Only a host that resolves open rules can answer.
  if (path === null || !getPlatform().toolControl) {
    // A plain click also focuses a pane, and the program chose the text under
    // it: only text showing the target or naming its issue (`owner/repo#12`),
    // or a modifier, says the click meant it.
    const deliberate = event.metaKey || event.ctrlKey || event.altKey || event.shiftKey
      || (displayText.trim() !== '' && classifyDisplayMatch(uri, displayText) === 'match')
      || namesForgeReference(uri, displayText);
    requestExternalLinkConfirmation(uri, displayText, source, deliberate);
    return;
  }
  // A triple-click's third click would open the file again, unkeyed Tools twice.
  if (event.detail > 2) return;
  const record: LinkPreview | null = preview ? { id, uri, failed: false } : null;
  if (record) lastPreview = record;
  dispatchDorControlRequest({
    requestId: `link-${crypto.randomUUID()}`,
    surfaceId: id,
    method: SURFACE_CONTROL_METHODS.tool,
    params: { file: uri, preview, cwd: source.cwd },
  }, (response) => {
    if (response.ok || response.error === PREVIEW_SUPERSEDED_ERROR || response.error === NAVIGATION_CANCELLED_ERROR || ownPreview?.failed) return;
    if (record) record.failed = true;
    // An unbounded time after the click (a Tool approval, a failed start): not its gesture.
    requestExternalLinkConfirmation(uri, displayText, source);
  }, { terminalLink: true });
}
