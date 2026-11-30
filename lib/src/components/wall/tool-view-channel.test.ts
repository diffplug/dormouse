/** @vitest-environment jsdom */
import { afterEach, expect, it, vi } from 'vitest';
import { connectToolView, toolView } from './tool-navigation';

const MARKDOWN = { toolScope: 'builtin', toolName: 'file', toolTarget: '/repo/a.md' };
let disconnect: (() => void) | undefined;
afterEach(() => { disconnect?.(); disconnect = undefined; document.body.textContent = ''; vi.restoreAllMocks(); });

function frame() {
  const iframe = document.createElement('iframe'); document.body.append(iframe);
  const post = vi.spyOn(iframe.contentWindow!, 'postMessage');
  disconnect = connectToolView('file', iframe, 'http://localhost:4000');
  const connection = post.mock.calls[0][0].connection;
  const emit = (data: Record<string, unknown>, origin = 'http://localhost:4000') => window.dispatchEvent(new MessageEvent('message', {
    source: iframe.contentWindow, origin, data: { dorTool: 1, connection, ...data },
  }));
  return { post, emit };
}

it('asks only a frame that answered, from its bound frame, origin and connection', async () => {
  const { emit, post } = frame();
  await expect(toolView('file', MARKDOWN)).rejects.toThrow(/still loading/);
  emit({ kind: 'ready' }, 'https://elsewhere.test');
  emit({ kind: 'ready', connection: 'old' });
  await expect(toolView('file', MARKDOWN)).rejects.toThrow(/still loading/);
  emit({ kind: 'ready' });
  const reading = toolView('file', MARKDOWN);
  const { request } = post.mock.calls.at(-1)![0];
  emit({ kind: 'view', request, position: { top: 1 } }, 'https://elsewhere.test');
  emit({ kind: 'view', request, position: { top: 42 } });
  expect(await reading).toEqual({ top: 42 });
});

it('a replacement connection retires the old one, and disconnect rejects what it left pending', async () => {
  const first = frame(); first.emit({ kind: 'ready' });
  const oldDisconnect = disconnect!;
  const second = frame();
  await expect(toolView('file', MARKDOWN)).rejects.toThrow(/still loading/);
  second.emit({ kind: 'ready' });
  const pending = toolView('file', MARKDOWN, { fragment: 'heading' });
  const rejected = expect(pending).rejects.toThrow(/disconnected/);
  oldDisconnect();
  disconnect!(); await rejected;
  await expect(toolView('file', MARKDOWN)).rejects.toThrow(/still loading/);
});
