/**
 * The host half of a Tool's save request: POST `TOOL_SAVE_REQUEST` to the
 * `save` path a Tool announced, or its `state` path to read its unsaved state,
 * on the port it announced, and read its `ToolSaveReply`. Bundled into the standalone sidecar as `tool-save.cjs` and
 * imported directly by the VS Code extension host, so the two hosts send the
 * same request.
 *
 * Match the renderer's request to the PTY owner's live announcement, then
 * verify its loopback listener in the network namespace sending the POST.
 */
import { request } from 'node:http';
import { TOOL_SAVE_REPLY_LIMIT, TOOL_SAVE_REQUEST, parseToolSaveReply, validToolServePath } from 'dor-tools-lib/osc';
import { listenerUrlsByPort } from '../components/wall/port-url';
import type { ToolEndpointKind, ToolSaveEndpoint } from '../lib/tool-save-endpoint';
import type { OpenPort } from '../lib/platform/types';
import { TOOL_SAVE_TIMEOUT_MS, TOOL_STATE_TIMEOUT_MS, type ToolSaveResult } from '../lib/platform/tool-types';

/** Tool serving's bracketed host for each loopback address. */
const LOOPBACK: Partial<Record<string, string>> = { '127.0.0.1': '127.0.0.1', '[::1]': '::1' };

export interface ToolSaveDeps {
  /** The live endpoint of `kind` observed by the PTY owner. Identity changes on run or endpoint replacement. */
  getEndpoint(id: string, kind: ToolEndpointKind): ToolSaveEndpoint | null;
  /** The host's own scan of each Session's process tree's listening ports. */
  openPortsMany(ids: string[]): Promise<Record<string, readonly OpenPort[]>>;
  timeoutMs?: number;
}

const failed = (error: string, dirty?: boolean): ToolSaveResult => ({ saved: false, error, ...(dirty === undefined ? {} : { dirty }) });

/** Ask the Tool to save, or (`kind: 'state'`) only whether it holds unsaved
 *  changes, `saved` then meaning clean. Never throws: every failure is a
 *  `saved: false` naming why, which the close prompt shows. */
export async function requestToolSave(value: unknown, deps: ToolSaveDeps): Promise<ToolSaveResult> {
  const { id, port, path, kind } = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>;
  if (typeof id !== 'string' || typeof port !== 'number' || !validToolServePath(path) || (kind !== 'save' && kind !== 'state')) {
    return failed('The Tool did not announce a usable save path.');
  }
  const current = () => deps.getEndpoint(id, kind);
  const endpoint = current();
  const changed = () => failed('The Tool no longer offers this save endpoint.');
  if (!endpoint || endpoint.port !== port || endpoint.path !== path) return changed();
  let ports: readonly OpenPort[] = [];
  try { ports = (await deps.openPortsMany([id]))[id] ?? []; } catch { /* no listener */ }
  if (current() !== endpoint) return changed();
  if (ports.some(entry => entry.port === port && entry.wslDistro !== undefined)) {
    return failed('The host cannot verify the Tool\'s WSL listener on Windows loopback.');
  }
  const listener = listenerUrlsByPort(ports).find((entry) => entry.port === port);
  const host = listener && LOOPBACK[listener.host];
  if (!listener || !host) return failed(`The Tool is no longer serving on port ${port}.`);
  let answer;
  try {
    // Percent-encodes what the path rule admits but HTTP does not; drops a fragment.
    const { pathname, search } = new URL(path, listener.url);
    answer = await post(host, port, pathname + search, deps.timeoutMs ?? (kind === 'state' ? TOOL_STATE_TIMEOUT_MS : TOOL_SAVE_TIMEOUT_MS));
  } catch {
    return failed('The Tool save request could not be constructed.');
  }
  if (current() !== endpoint) return changed();
  if ('error' in answer) return failed(answer.error);
  const reply = parseToolSaveReply(answer.body);
  if (!reply) return failed('The Tool answered the save request with something other than a save reply.');
  if (reply.error !== undefined) return failed(reply.error, reply.dirty);
  return reply.dirty ? failed('The Tool still reports unsaved changes.', true) : { saved: true };
}

/** One POST with no redirect following (Node's `http` follows none), a whole-
 *  exchange deadline, and at most `TOOL_SAVE_REPLY_LIMIT` bytes read. */
function post(host: string, port: number, path: string, timeoutMs: number): Promise<{ body: string } | { error: string }> {
  const body = JSON.stringify(TOOL_SAVE_REQUEST);
  const signal = AbortSignal.timeout(timeoutMs);
  return new Promise((resolve) => {
    const fail = (error: string) => resolve({ error: signal.aborted ? 'The Tool did not finish saving in time.' : error });
    const req = request({
      host, port, path, method: 'POST', agent: false, signal,
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) },
    }, (res) => {
      const status = res.statusCode ?? 0;
      // A non-2xx status, a redirect included, fails without its body.
      if (status < 200 || status > 299) { resolve({ error: `The Tool refused to save (HTTP ${status}).` }); req.destroy(); return; }
      const chunks: Buffer[] = [];
      let length = 0;
      res.on('data', (chunk: Buffer) => {
        length += chunk.length;
        if (length > TOOL_SAVE_REPLY_LIMIT) { resolve({ error: 'The Tool answered the save request at too great a length.' }); req.destroy(); return; }
        chunks.push(chunk);
      });
      res.on('end', () => resolve({ body: Buffer.concat(chunks).toString('utf8') }));
      res.on('error', () => fail('The Tool closed the connection while answering the save request.'));
    });
    req.on('upgrade', (res, socket) => {
      socket.destroy();
      resolve({ error: `The Tool refused to save (HTTP ${res.statusCode}).` });
    });
    req.on('error', () => fail('The Tool could not be reached to save.'));
    req.end(body);
  });
}
