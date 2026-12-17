import { useContext, useEffect, useLayoutEffect, useState, useSyncExternalStore } from 'react';
import { parseRenderMode } from 'dor-lib-common/browser-providers';
import type { OpenHandler } from 'dor/commands/types';
import { ExternalLinkModal } from './ExternalLinkModal';
import {
  clearExternalLinkConfirmation,
  getExternalLinkConfirmationSnapshot,
  subscribeExternalLinkConfirmation,
  type PendingExternalLink,
} from '../lib/external-link-confirmation';
import { messageOf } from '../lib/errors';
import { getPlatform } from '../lib/platform';
import { fileLinkSource, fileLinkViewers, linkAnchor, openFileLink } from './wall/confirmed-file-open';
import { useDialogKeyboardOwner, WallActionsContext } from './wall/wall-context';
import { urlTargets } from './wall/TerminalContextView';
import { hostPageModes } from './wall/browser-automation';
import { iframeRefusal } from './wall/browser-url';
import { rememberBrowserProvider } from './wall/BrowserProviderSwitch';

export function ExternalLinkModalHost() {
  const pending = useSyncExternalStore(
    subscribeExternalLinkConfirmation,
    getExternalLinkConfirmationSnapshot,
  );
  const actions = useContext(WallActionsContext);
  // A link to a page a browser pane already shows brings that pane forward
  // instead: nothing new loads, so nothing asks, whatever the link's text.
  // Only a click that meant the link moves the focus there. Decided before
  // the first paint, so the dialog never shows.
  const [askedId, setAskedId] = useState<number>();
  useLayoutEffect(() => {
    if (!pending || askedId === pending.id) return;
    if (!pending.answer && actions.onShowOpenPage?.(pending.uri, pending.deliberate === true)) clearExternalLinkConfirmation();
    else setAskedId(pending.id);
  });
  const asking = pending !== null && askedId === pending.id;
  useDialogKeyboardOwner(asking);
  // Each click owns its lookup, selection and launch result, even for the same URL.
  if (!asking) return null;
  return pending.answer ? <PendingAnswerDialog key={pending.id} request={pending} /> : <PendingLinkDialog key={pending.id} request={pending} />;
}

/** A question another flow awaits: confirming only answers it. A Tool's page
 *  or its own `open` can raise it with no click of the user's, so it starts
 *  on Cancel. */
function PendingAnswerDialog({ request }: { request: PendingExternalLink }) {
  const confirm = () => {
    if (getExternalLinkConfirmationSnapshot() !== request) return;
    request.answer!(true);
    clearExternalLinkConfirmation();
  };
  return <ExternalLinkModal request={request} onCancel={clearExternalLinkConfirmation} onConfirm={confirm} />;
}

/** The request as this host can act on it: a host that cannot hand a link to
 *  another app shows that link blocked. */
function forHost(request: PendingExternalLink): PendingExternalLink {
  const d = request.decision;
  if (d.status !== 'openable' || !d.otherApp || getPlatform().opensOtherApps !== false) return request;
  // `tel:` is outside STANDARD_SCHEMES but inside standalone's shell-open scope.
  if (d.scheme === 'tel') return request;
  const reason = `This app cannot hand ${d.scheme}: links to another app.`;
  return { ...request, decision: { status: 'blocked', scheme: d.scheme, displayUri: d.displayUri, reason } };
}

function PendingLinkDialog({ request }: { request: PendingExternalLink }) {
  const [shown] = useState(() => forHost(request));
  const decision = shown.decision.status === 'openable' && shown.verdict !== 'deceptive' ? shown.decision : null;
  // A `file:` link opens through `dor open`, never the system URL opener.
  const [source] = useState(() => decision?.scheme === 'file' ? fileLinkSource(request.source) : null);
  const fileSource = typeof source === 'object' ? source : null;
  // A terminal's http(s) link opens wherever a page can on this host, a pane beside it first.
  const [webSource] = useState(() => (decision?.scheme === 'http' || decision?.scheme === 'https') && request.source ? request.source : null);
  const actions = useContext(WallActionsContext);
  const targets = webSource ? urlTargets(hostPageModes(), { iframeRefusal: iframeRefusal(decision!.uri) }).filter(target => !target.disabled) : [];
  const [viewers, setViewers] = useState<OpenHandler[]>([]);
  const handlers = webSource ? targets.map(({ text, icon }) => ({ tool: text, icon })) : viewers;
  const [error, setError] = useState(typeof source === 'string' ? source : undefined);
  const [busy, setBusy] = useState(fileSource !== null);
  // A cancelled or replaced dialog ignores its outstanding replies and callbacks.
  const current = () => getExternalLinkConfirmationSnapshot() === request;
  const fail = (err: unknown) => {
    if (!current()) return;
    setBusy(false);
    setError(messageOf(err));
  };

  useEffect(() => {
    if (!decision || !fileSource) return;
    fileLinkViewers(decision.uri, fileSource).then(found => {
      if (!current()) return;
      setBusy(false);
      setViewers(found);
    }, fail);
  // keyed per request
  }, []);

  /** Holds the dialog busy until `opening` settles: closed on success, its failure shown. */
  const settle = (opening: Promise<void>) => {
    setError(undefined);
    setBusy(true);
    opening.then(() => { if (current()) clearExternalLinkConfirmation(); }, fail);
  };

  const confirm = (selected = 0) => {
    if (!decision || !current() || busy) return;
    const mode = targets[selected]?.mode;
    if (webSource && mode && mode !== 'system') {
      const { provider } = parseRenderMode(mode);
      if (provider) rememberBrowserProvider(provider);
      return settle(Promise.resolve().then(() => actions.onOpenBrowserPane?.(linkAnchor(webSource), decision.uri, mode)));
    }
    if (source === null) {
      const platform = getPlatform();
      if (!platform.openExternal) return setError('This host cannot open external links.');
      const opened = platform.openExternal(decision.uri);
      if (!opened) return clearExternalLinkConfirmation();
      // A host that answers keeps the dialog until the opener has, so a refusal shows here.
      setError(undefined);
      setBusy(true);
      void opened.then((refusal) => {
        if (refusal !== undefined) fail(refusal);
        else if (current()) clearExternalLinkConfirmation();
      });
      return;
    }
    if (typeof source === 'string') return setError(source);
    settle(openFileLink(decision.uri, source, selected > 0 ? viewers[selected].tool : undefined));
  };

  return (
    <ExternalLinkModal
      request={shown}
      onCancel={clearExternalLinkConfirmation}
      onConfirm={confirm}
      handlers={handlers}
      deliberate={request.deliberate}
      busy={busy}
      error={error}
    />
  );
}
