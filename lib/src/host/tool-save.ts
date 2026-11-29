/**
 * The host half of a Tool's save request (`docs/specs/dor-tool.md` -> Closing
 * unsaved Tools; audited by `docs/specs/security-local.md` -> Dor Tool
 * configuration): POST `TOOL_SAVE_REQUEST` to the `save` path a Tool announced,
 * on the port it serves on, and read its `ToolSaveReply`. Bundled into the
 * standalone sidecar as `tool-save.cjs` and imported directly by the VS Code
 * extension host, so the two hosts send the same request.
 *
 * Everything in the request comes from the webview realm, so none of it is
 * taken on trust: the path must pass the announcement's own rule, and the port
 * must be listening, now, in the Session's own process tree — the scan that
 * Tool serving selects from — at a loopback address that listener answers on.
 */
import { request } from 'node:http';
import { TOOL_SAVE_REPLY_LIMIT, TOOL_SAVE_REQUEST, parseToolSaveReply, validToolServePath } from 'dor-tools-lib/osc';
import type { OpenPort } from '../lib/platform/types';
import type { ToolSaveRequest, ToolSaveResult } from '../lib/platform/tool-types';

/** As long as the save channel waits for a framed editor. */
export const TOOL_SAVE_TIMEOUT_MS = 15_000;
const ID_LIMIT = 256;

export interface ToolSaveDeps {
  /** The Session's process tree's listening ports, from the host's own scan;
   *  empty for a Session with no live PTY. */
  listening(id: string): Promise<readonly OpenPort[]>;
  timeoutMs?: number;
}

/** A renderer's request, or null when any field is unusable. */
export function readToolSaveRequest(value: unknown): ToolSaveRequest | null {
  if (typeof value !== 'object' || value === null) return null;
  const { id, port, path } = value as Record<string, unknown>;
  // The port is checked against the Session's scan, which only a real one matches.
  if (typeof id !== 'string' || id.length === 0 || id.length > ID_LIMIT || typeof port !== 'number') return null;
  return validToolServePath(path) ? { id, port, path } : null;
}

const WILDCARD_LOOPBACK: Partial<Record<string, string>> = { '0.0.0.0': '127.0.0.1', '::': '::1' };

/** The loopback address `port`'s own listener answers on, IPv4 first, or null
 *  when the Session binds it nowhere on loopback. Never `localhost`, which may
 *  resolve to another process's listener; a wildcard takes the host's
 *  `connectAddress`, whose null means another listener shadows it. */
export function loopbackAddressFor(ports: readonly OpenPort[], port: number): string | null {
  const addresses = new Set(ports.filter((entry) => entry.protocol === 'tcp' && entry.port === port).map((entry) =>
    entry.connectAddress !== undefined ? entry.connectAddress : WILDCARD_LOOPBACK[entry.address] ?? entry.address));
  return addresses.has('127.0.0.1') ? '127.0.0.1' : addresses.has('::1') ? '::1' : null;
}

const failed = (error: string, dirty?: boolean): ToolSaveResult => ({ saved: false, error, ...(dirty === undefined ? {} : { dirty }) });

/** Ask the Tool to save. Never throws: every failure is a `saved: false`
 *  naming why, which the close prompt shows. */
export async function requestToolSave(value: unknown, deps: ToolSaveDeps): Promise<ToolSaveResult> {
  const asked = readToolSaveRequest(value);
  if (!asked) return failed('The Tool did not announce a usable save path.');
  let ports: readonly OpenPort[];
  try { ports = await deps.listening(asked.id); } catch { ports = []; }
  const host = loopbackAddressFor(ports, asked.port);
  if (!host) return failed(`The Tool is no longer serving on port ${asked.port}.`);
  const answer = await post(host, asked.port, asked.path, deps.timeoutMs ?? TOOL_SAVE_TIMEOUT_MS);
  if ('error' in answer) return failed(answer.error);
  if (answer.status < 200 || answer.status > 299) return failed(`The Tool refused to save (HTTP ${answer.status}).`);
  const reply = parseToolSaveReply(answer.body);
  if (!reply) return failed('The Tool answered the save request with something other than a save reply.');
  if (reply.error !== undefined) return failed(reply.error, reply.dirty);
  return reply.dirty ? failed('The Tool still reports unsaved changes.', true) : { saved: true };
}

/** One POST with no redirect following (Node's `http` follows none), a whole-
 *  exchange deadline, and at most `TOOL_SAVE_REPLY_LIMIT` bytes read. */
function post(host: string, port: number, path: string, timeoutMs: number): Promise<{ status: number; body: string } | { error: string }> {
  const body = JSON.stringify(TOOL_SAVE_REQUEST);
  return new Promise((resolve) => {
    let settled = false;
    const settle = (answer: { status: number; body: string } | { error: string }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      req.destroy();
      resolve(answer);
    };
    const req = request({
      host, port, path, method: 'POST', agent: false,
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) },
    }, (res) => {
      const status = res.statusCode ?? 0;
      // A non-2xx status, a redirect included, fails without its body.
      if (status < 200 || status > 299) { settle({ status, body: '' }); return; }
      const chunks: Buffer[] = [];
      let length = 0;
      res.on('data', (chunk: Buffer) => {
        length += chunk.length;
        if (length > TOOL_SAVE_REPLY_LIMIT) { settle({ error: 'The Tool answered the save request at too great a length.' }); return; }
        chunks.push(chunk);
      });
      res.on('end', () => settle({ status, body: Buffer.concat(chunks).toString('utf8') }));
      res.on('error', () => settle({ error: 'The Tool closed the connection while answering the save request.' }));
    });
    const timer = setTimeout(() => settle({ error: 'The Tool did not finish saving in time.' }), timeoutMs);
    req.on('error', () => settle({ error: 'The Tool could not be reached to save.' }));
    req.end(body);
  });
}
