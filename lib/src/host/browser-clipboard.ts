import type { ViewerBrowserInput } from '../lib/platform/browser-automation';
import { within } from '../lib/settle-within';
import { INPUT_BACKLOG } from './browser-viewer';

// Fixed scripts run in the page. Keep clipboard text out of script source
// (and the provider CLI's argv): a paste takes it as a CDP value argument.
const FOCUS = `
  let doc = document, el = doc.activeElement || doc.body;
  while (el) {
    if (el.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
    else if (el.tagName === 'IFRAME' && el.contentDocument) {
      doc = el.contentDocument;
      el = doc.activeElement || doc.body;
    } else break;
  }
`;
const SELECTION = `
  const selection = () => el?.selectionStart != null
    ? el.value.slice(el.selectionStart, el.selectionEnd)
    : String(doc.getSelection() || '');
`;

export const SELECT_ALL = `(() => {
  ${FOCUS}
  if (el?.select && 'value' in el) el.select();
  else doc.execCommand('selectAll');
  return '';
})()`;

// Custom editors can own the selection outside the DOM. Give their handlers
// first refusal, just as the browser does before its default selection edit.
export function copyScript(op: 'copy' | 'cut'): string {
  return `(() => {
    ${FOCUS}
    ${SELECTION}
    if (!el || el.type === 'password') return '';
    const clipboardData = new DataTransfer();
    const event = new ClipboardEvent('${op}', { clipboardData, bubbles: true, cancelable: true, composed: true });
    if (!el.dispatchEvent(event)) return clipboardData.getData('text/plain');
    const text = selection();
    ${op === 'cut' ? "if (text && !el.readOnly && !el.disabled) doc.execCommand('delete');" : ''}
    return text;
  })()`;
}

const PASTE = `function(text) {
  ${FOCUS}
  if (!el || el.tagName === 'IFRAME') return false;
  const clipboardData = new DataTransfer();
  clipboardData.setData('text/plain', text);
  const event = new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true, composed: true });
  return !el.dispatchEvent(event);
}`;

// Headless Chrome keeps a private clipboard. Observe just the next trusted
// click, restoring the page's methods after its handlers run. Never read the
// browser clipboard or give the page a host binding or a permission.
const WATCH_CLICK = `new Promise(resolve => {
  const key = Symbol.for('dormouse.pendingClick');
  window[key]?.();
  function stop() {
    window.removeEventListener('click', click, true);
    if (window[key] === stop) delete window[key];
  }
  window[key] = stop;
  setTimeout(() => { stop(); resolve(''); }, 1000);
  function click(event) {
    if (!event.isTrusted) return;
    stop();
    const clipboard = navigator.clipboard;
    const restore = [];
    function watch(name, read) {
      const original = clipboard?.[name];
      if (!original) return;
      const own = Object.getOwnPropertyDescriptor(clipboard, name);
      function write(value) {
        const result = original.apply(this, arguments);
        result.then(() => read(value)).then(resolve, () => {});
        return result;
      }
      Object.defineProperty(clipboard, name, { configurable: true, writable: true, value: write });
      restore.push(() => {
        if (clipboard[name] !== write) return;
        if (own) Object.defineProperty(clipboard, name, own);
        else delete clipboard[name];
      });
    }
    function copied(e) {
      if (!e.isTrusted) return;
      ${FOCUS}
      ${SELECTION}
      if (el?.type === 'password') return;
      const text = selection();
      queueMicrotask(() => resolve(e.defaultPrevented ? e.clipboardData.getData('text/plain') : text));
    }
    window.addEventListener('copy', copied, true);
    setTimeout(() => {
      window.removeEventListener('copy', copied, true);
      for (const undo of restore) undo();
    }, 0);
    watch('writeText', text => text);
    watch('write', async items => (await items[0].getType('text/plain')).text());
  }
  window.addEventListener('click', click, true);
})`;

// The most a page's own click may put on the OS clipboard.
const CLICK_COPY_MAX = 1_048_576;

type PageCall = (method: string, params: Record<string, unknown>) => Promise<unknown>;
type Evaluation = { result?: { objectId?: string; value?: unknown } };

interface ClipboardInputDeps {
  connect(targetId: string, signal: AbortSignal): Promise<PageCall | undefined>;
  forward(message: ViewerBrowserInput): void;
  writeClipboardText(text: string): void | Promise<void>;
  log(message: string): void;
}

/** One active page per viewer. Its CDP session and pending gestures end
 * together when the tab changes, the pane parks or the stream closes. */
export function clipboardInput(deps: ClipboardInputDeps) {
  type Page = { id: string; controller: AbortController; ready: Promise<PageCall | undefined> };
  let page: Page | undefined;
  // Bumped whenever a pending copy or paste may target another document.
  let gesture = 0;
  const queue: ViewerBrowserInput[] = [];
  let busy = false;

  // Text waiting for the old document is dropped; clicks and keys still go.
  function navigated() {
    gesture++;
    // Keep input order while dropping pastes intended for the previous document.
    let kept = 0;
    for (const message of queue) if (message.type !== 'input_text') queue[kept++] = message;
    queue.length = kept;
  }

  function follow(id: string | undefined) {
    if (page?.id === id) return;
    page?.controller.abort();
    navigated();
    page = id ? connect(id) : undefined;
  }

  function connect(id: string): Page {
    const controller = new AbortController();
    const ready = deps.connect(id, controller.signal).catch(() => {
      controller.abort();
      deps.log('[agent-browser] clipboard unavailable');
      return undefined;
    });
    return { id, controller, ready };
  }

  // Wait only for the listener to be installed before forwarding the press.
  // Waiting for the actual copy would block the click that produces it.
  async function watch(call: PageCall) {
    const current = ++gesture;
    const result = await call('Runtime.evaluate', { expression: WATCH_CLICK }) as Evaluation | undefined;
    const promiseObjectId = result?.result?.objectId;
    if (!promiseObjectId) return;
    if (current !== gesture) {
      void call('Runtime.releaseObject', { objectId: promiseObjectId });
      return;
    }
    const answer = call('Runtime.awaitPromise', { promiseObjectId, returnByValue: true });
    void within(answer, 1500, 'clipboard click').then(async value => {
      const text = (value as Evaluation | undefined)?.result?.value;
      if (current !== gesture || typeof text !== 'string' || !text || text.length > CLICK_COPY_MAX) return;
      await deps.writeClipboardText(text);
    }).catch(() => deps.log('[agent-browser] clipboard click failed'))
      .finally(() => call('Runtime.releaseObject', { objectId: promiseObjectId }));
  }

  /** Whether the page took `text`, as of the document `start` names. */
  async function paste(call: PageCall, text: string, start: number) {
    const answer = await call('Runtime.evaluate', { expression: 'document' }) as Evaluation | undefined;
    const objectId = answer?.result?.objectId;
    if (!objectId) return false;
    try {
      if (gesture !== start) return false;
      const result = await call('Runtime.callFunctionOn', {
        objectId, functionDeclaration: PASTE, arguments: [{ value: text }], returnByValue: true,
      }) as Evaluation | undefined;
      if (gesture === start && result?.result?.value === false) await call('Input.insertText', { text });
      return true;
    } finally {
      void call('Runtime.releaseObject', { objectId });
    }
  }

  // Keep each paste ahead of the following input across the two sockets.
  function input(message: ViewerBrowserInput): boolean {
    if (busy) {
      // Pointer motion alone can exhaust the backlog in two seconds. Only
      // combine adjacent samples, never across a press, release or edit.
      const tail = queue.length - 1;
      const last = queue[tail];
      if (last?.type === 'input_mouse' && message.type === 'input_mouse' && last.eventType === message.eventType
          && last.buttons === message.buttons && last.modifiers === message.modifiers) {
        if (message.eventType === 'mouseMoved') {
          queue[tail] = message;
          return true;
        }
        if (message.eventType === 'mouseWheel' && last.x === message.x && last.y === message.y) {
          queue[tail] = {
            ...message,
            deltaX: (last.deltaX ?? 0) + (message.deltaX ?? 0),
            deltaY: (last.deltaY ?? 0) + (message.deltaY ?? 0),
          };
          return true;
        }
      }
      if (queue.length >= INPUT_BACKLOG) return false;
      queue.push(message);
      return true;
    }
    const activation = message.type === 'input_mouse' ? message.eventType === 'mousePressed' && message.button === 'left'
      : message.type === 'input_keyboard' && message.eventType === 'keyDown' && (message.key === 'Enter' || message.key === ' ');
    if (!page || (!activation && message.type !== 'input_text')) {
      deps.forward(message);
      return true;
    }
    // A failed attach can be retried on the next gesture in the same tab.
    if (page.controller.signal.aborted) page = connect(page.id);
    busy = true;
    const start = gesture;
    // Only connection setup has a deadline. A busy renderer may take time
    // to run the edit. Socket close settles CDP calls, and INPUT_BACKLOG
    // bounds the queue while we wait.
    void page.ready.then(async call => {
      if (!call || gesture !== start) return false;
      if (message.type === 'input_text') return paste(call, message.text, start);
      await watch(call);
      return true;
    }).catch(() => {
      // Never replay a paste the page may already have handled.
      deps.log('[agent-browser] clipboard input failed');
      return true;
    }).then(handled => {
      // Text the page never took falls back to stream keys, unless its
      // document is gone.
      if (activation || (!handled && gesture === start)) deps.forward(message);
      busy = false;
      while (!busy && queue.length) input(queue.shift()!);
    });
    return true;
  }
  return { follow, input, navigated };
}
