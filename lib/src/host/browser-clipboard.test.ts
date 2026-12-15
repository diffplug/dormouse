// @vitest-environment node
import { expect, it, vi } from 'vitest';
import { clipboardInput } from './browser-clipboard';
import { INPUT_BACKLOG } from './browser-viewer';

const press = { type: 'input_mouse', eventType: 'mousePressed', x: 1, y: 1, button: 'left', buttons: 1, clickCount: 1, modifiers: 0 } as const;
const key = { type: 'input_keyboard', eventType: 'keyDown', key: 'a', code: 'KeyA', text: 'a', windowsVirtualKeyCode: 65, modifiers: 0 } as const;
const paste = { type: 'input_text', text: "line 1\n'quoted' 🙂" } as const;

function fixture() {
  const copy = Promise.withResolvers<unknown>();
  const event = Promise.withResolvers<unknown>();
  const forward = vi.fn();
  const writeClipboardText = vi.fn();
  const call = vi.fn(async (method: string, args: Record<string, unknown>) => {
    if (method === 'Runtime.evaluate') return { result: { objectId: args.expression === 'document' ? 'doc' : 'promise' } };
    if (method === 'Runtime.awaitPromise') return copy.promise;
    if (method === 'Runtime.callFunctionOn') return event.promise;
    return {};
  });
  const connect = vi.fn(async (_id: string, _signal: AbortSignal) => call);
  const bridge = clipboardInput({ forward, connect, log: vi.fn(), writeClipboardText });
  return { ...bridge, connect, forward, writeClipboardText, call, copy, event };
}

it('leaves the stream alone without a page target and never arms a copy for hover or ordinary typing', async () => {
  const f = fixture();
  f.input(paste);
  f.follow('t1');
  const hover = { ...press, eventType: 'mouseMoved' as const };
  f.input(hover);
  f.input(key);
  await Promise.resolve();
  expect(f.forward.mock.calls).toEqual([[paste], [hover], [key]]);
  expect(f.call).not.toHaveBeenCalled();
});

it.each(['t2', undefined, 't1'])('accepts a button copy only while its viewer remains on the same target (%s)', async next => {
  const f = fixture();
  f.follow('t1');
  f.input(press);
  await vi.waitFor(() => expect(f.forward).toHaveBeenCalledWith(press));
  f.follow(next);
  f.copy.resolve({ result: { value: 'button' } });
  await vi.waitFor(() => expect(f.call).toHaveBeenCalledWith('Runtime.releaseObject', { objectId: 'promise' }));
  expect(f.connect.mock.calls[0][1].aborted).toBe(next !== 't1');
  expect(f.writeClipboardText.mock.calls).toEqual(next === 't1' ? [['button']] : []);
});

it.each([false, true])('gives page paste handlers one chance before default insertion (cancelled=%s)', async cancelled => {
  const f = fixture();
  f.follow('t1');
  f.input(paste);
  f.input(key);
  await vi.waitFor(() => expect(f.call).toHaveBeenCalledWith('Runtime.callFunctionOn', expect.objectContaining({
    objectId: 'doc', arguments: [{ value: paste.text }], functionDeclaration: expect.not.stringContaining(paste.text),
  })));
  expect(f.forward).not.toHaveBeenCalled();
  f.event.resolve({ result: { value: cancelled } });
  await vi.waitFor(() => expect(f.forward.mock.calls).toEqual([[key]]));
  expect(f.call.mock.calls.filter(([name]) => name === 'Input.insertText')).toEqual(cancelled ? [] : [['Input.insertText', { text: paste.text }]]);
});

it('keeps a busy viewer connected through sustained pointer motion and scrolling without losing edits', async () => {
  const f = fixture();
  f.follow('t1');
  f.input(press);
  const drag = { ...press, eventType: 'mouseMoved' } as const;
  const release = { ...press, eventType: 'mouseReleased', buttons: 0 } as const;
  const hover = { ...drag, button: 'none', buttons: 0 } as const;
  const wheel = { ...hover, eventType: 'mouseWheel', deltaX: -1, deltaY: 2 } as const;
  const n = INPUT_BACKLOG * 2;
  for (let x = 1; x <= n; x++) expect(f.input({ ...drag, x })).toBe(true);
  f.input(release);
  for (let x = 1; x <= n; x++) expect(f.input({ ...hover, x })).toBe(true);
  f.input(paste);
  for (let i = 0; i < n; i++) expect(f.input(wheel)).toBe(true);
  f.input(key);
  f.copy.resolve({ result: { value: '' } });
  f.event.resolve({ result: { value: false } });
  await vi.waitFor(() => expect(f.forward).toHaveBeenCalledWith(key));
  expect(f.forward.mock.calls.map(([m]) => m)).toEqual([
    press, { ...drag, x: n }, release, { ...hover, x: n }, { ...wheel, deltaX: -n, deltaY: n * 2 }, key,
  ]);
  expect(f.call).toHaveBeenCalledWith('Input.insertText', { text: paste.text });
});

it('retries a failed attach on the next clipboard gesture in the same tab', async () => {
  const f = fixture();
  f.connect.mockRejectedValueOnce(new Error('clipboard attach timed out'));
  f.follow('t1');
  f.input(paste);
  f.input(paste);
  f.event.resolve({ result: { value: false } });
  await vi.waitFor(() => expect(f.call).toHaveBeenCalledWith('Input.insertText', { text: paste.text }));
  expect(f.forward.mock.calls).toEqual([[paste]]);
  expect(f.connect).toHaveBeenCalledTimes(2);
});

it.each([press, paste])('waits for a busy page on $type and keeps the clipboard working on that tab', async first => {
  vi.useFakeTimers();
  try {
    const f = fixture();
    const evaluated = Promise.withResolvers<unknown>();
    f.call.mockImplementationOnce(() => evaluated.promise);
    f.follow('t1');
    f.input(first);
    f.input(first === press ? paste : press);
    await vi.advanceTimersByTimeAsync(3000);
    expect(f.forward).not.toHaveBeenCalled();
    expect(f.connect.mock.calls[0][1].aborted).toBe(false);
    evaluated.resolve({ result: { objectId: first === press ? 'promise' : 'doc' } });
    f.event.resolve({ result: { value: false } });
    f.copy.resolve({ result: { value: 'button' } });
    await vi.advanceTimersByTimeAsync(0);
    expect(f.forward.mock.calls).toEqual([[press]]);
    expect(f.writeClipboardText.mock.calls).toEqual([['button']]);
    expect(f.call.mock.calls.filter(([name]) => name === 'Input.insertText')).toEqual([['Input.insertText', { text: paste.text }]]);
  } finally {
    vi.useRealTimers();
  }
});

it.each(['tab switch', 'navigation'])('still forwards a press in flight and the keys behind it across a %s, dropping queued text', async change => {
  const f = fixture();
  const evaluated = Promise.withResolvers<unknown>();
  f.call.mockImplementationOnce(() => evaluated.promise);
  f.follow('t1');
  f.input(press);
  f.input(paste);
  f.input(key);
  await vi.waitFor(() => expect(f.call).toHaveBeenCalledTimes(1));
  if (change === 'tab switch') f.follow('t2');
  else f.navigated();
  evaluated.resolve(undefined);
  await vi.waitFor(() => expect(f.forward.mock.calls).toEqual([[press], [key]]));
});

it.each(['tab switch', 'navigation'])('drops the default insertion and queued text on a %s', async change => {
  const f = fixture();
  f.follow('t1');
  f.input(paste);
  f.input(paste);
  await vi.waitFor(() => expect(f.call).toHaveBeenCalledWith('Runtime.callFunctionOn', expect.anything()));
  if (change === 'tab switch') f.follow('t2');
  else f.navigated();
  f.event.resolve({ result: { value: false } });
  await vi.waitFor(() => expect(f.call).toHaveBeenCalledWith('Runtime.releaseObject', { objectId: 'doc' }));
  expect(f.call.mock.calls.map(([name]) => name)).toEqual(['Runtime.evaluate', 'Runtime.callFunctionOn', 'Runtime.releaseObject']);
  expect(f.forward).not.toHaveBeenCalled();
});
