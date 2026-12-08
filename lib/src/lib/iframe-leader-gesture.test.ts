/** @vitest-environment jsdom */
import { afterEach, expect, it, vi } from 'vitest';
import { _resetCommandModeGestureForTesting, getLeaderGesture, setCommandModeGestureSetting } from './command-mode-gesture';
import { connectIframeLeaderGesture } from './iframe-leader-gesture';

afterEach(() => { document.body.textContent = ''; _resetCommandModeGestureForTesting(); vi.restoreAllMocks(); });

it('answers only its own frame, sends each change, and stops after disposal', () => {
  const frame = document.createElement('iframe'); document.body.append(frame);
  const post = vi.spyOn(frame.contentWindow!, 'postMessage');
  const dispose = connectIframeLeaderGesture(frame, 'http://localhost:4000');
  expect(post).toHaveBeenLastCalledWith({ __dormouse: 'leader-gesture', gesture: getLeaderGesture() }, 'http://localhost:4000');
  const request = (origin: string, source = frame.contentWindow) => window.dispatchEvent(new MessageEvent('message', {
    origin, source, data: { __dormouse: 'leader-gesture-request' },
  }));
  request('https://elsewhere.test'); request('http://localhost:4000', window);
  expect(post).toHaveBeenCalledTimes(1);
  request('http://localhost:4000');
  expect(post).toHaveBeenCalledTimes(2);
  const custom = { first: 'ShiftLeft', second: 'ShiftRight' } as const;
  setCommandModeGestureSetting({ useDefault: false, custom });
  expect(post).toHaveBeenLastCalledWith({ __dormouse: 'leader-gesture', gesture: custom }, 'http://localhost:4000');
  dispose(); request('http://localhost:4000');
  setCommandModeGestureSetting({ useDefault: true, custom });
  expect(post).toHaveBeenCalledTimes(3);
});
