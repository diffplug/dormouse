/** @vitest-environment jsdom */
import { afterEach, expect, it, vi } from 'vitest';
import { connectIframeValue } from './iframe-request';

afterEach(() => { document.body.textContent = ''; vi.restoreAllMocks(); });

it('answers only its own frame, sends each change of the value, and stops after disposal', () => {
  const ORIGIN = 'http://localhost:4000';
  const frame = document.createElement('iframe'); document.body.append(frame);
  const post = vi.spyOn(frame.contentWindow!, 'postMessage');
  let value = 'a';
  let notify = () => {};
  const dispose = connectIframeValue(frame, ORIGIN, 'value-request', () => value, (v) => ({ __dormouse: 'value', v }),
    (listener) => { notify = listener; return () => { notify = () => {}; }; });
  const sent = (v: string) => [{ __dormouse: 'value', v }, ORIGIN];
  expect(post.mock.calls).toEqual([sent('a')]);
  const request = (origin: string, source = frame.contentWindow) => window.dispatchEvent(new MessageEvent('message', {
    origin, source, data: { __dormouse: 'value-request' },
  }));
  request('https://elsewhere.test'); request(ORIGIN, window);
  expect(post).toHaveBeenCalledTimes(1);
  request(ORIGIN);
  expect(post).toHaveBeenCalledTimes(2);
  // A notice that leaves the value as it was sends nothing.
  notify();
  expect(post).toHaveBeenCalledTimes(2);
  value = 'b'; notify();
  expect(post).toHaveBeenLastCalledWith(...sent('b'));
  dispose(); value = 'c'; notify(); request(ORIGIN);
  expect(post).toHaveBeenCalledTimes(3);
});
