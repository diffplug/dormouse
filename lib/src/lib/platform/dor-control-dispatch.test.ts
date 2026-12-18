// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { cancelDorControlRequest, dispatchDorControlRequest } from './dor-control-dispatch';

it('a late answer cannot reply to or unregister the next use of a cancelled id', () => {
  const request = { requestId: 'dor-reused', method: 'surface.read', params: {} };
  const replies = vi.fn();
  function dispatch() {
    const received = vi.fn();
    window.addEventListener('dormouse:control-request', received, { once: true });
    dispatchDorControlRequest(request, replies);
    return received.mock.calls[0][0].detail;
  }
  const first = dispatch();
  cancelDorControlRequest(request.requestId);
  const next = dispatch();
  first.respond({ ok: true, result: 'stale' });
  cancelDorControlRequest(request.requestId);
  expect(next.signal.aborted).toBe(true);
  expect(replies).not.toHaveBeenCalled();
});
