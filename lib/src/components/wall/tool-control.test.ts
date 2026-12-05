import { describe, expect, it, vi } from 'vitest';
import { handleToolControl } from './tool-control';
import type { DorControlRequest } from './use-dor-control';

describe('handleToolControl', () => {
  // A Tool's message is answered by the PTY owner (docs/specs/dor-tool.md ->
  // Tool channel); one reaching a webview acts on nothing here.
  it('refuses a Tool message that reaches the webview', async () => {
    const respond = vi.fn();
    await handleToolControl({ requestId: 'dor-1', surfaceId: 'surface:1', method: 'tool.message', params: { v: 1, run: 'r', verb: 'open', path: '/etc/passwd' }, respond } as DorControlRequest);
    expect(respond).toHaveBeenCalledWith({ ok: false, error: expect.any(String) });
  });
});
